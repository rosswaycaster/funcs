use crate::{model::Model, Reader};
use rquickjs::{
    function::Func, CatchResultExt, Context, Ctx, Exception, Function, Object, Promise, Result,
    Runtime, TypedArray,
};
use sha2::{Digest, Sha256};
use std::{cell::RefCell, rc::Rc};

pub struct Policy(Context);

fn checked<T>(ctx: &Ctx, result: std::result::Result<T, i32>) -> Result<T> {
    result.map_err(|code| Exception::throw_message(ctx, &format!("Native kernel error {code}")))
}

fn read(ctx: &Ctx, reader: &Reader, name: &str, digest: &str) -> Result<Vec<u8>> {
    if name.starts_with('.')
        || name.is_empty()
        || !name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"_.-".contains(&c))
    {
        return Err(Exception::throw_message(ctx, "Invalid asset filename"));
    }
    let bytes = reader(name).map_err(|e| Exception::throw_message(ctx, &e))?;
    if !digest.is_empty() && format!("{:x}", Sha256::digest(&bytes)) != digest {
        return Err(Exception::throw_message(
            ctx,
            &format!("Model verification failed: {name}"),
        ));
    }
    Ok(bytes)
}

fn model_bytes(ctx: &Ctx, reader: &Reader, name: &str, sha: &str) -> Result<Vec<u8>> {
    if sha.len() != 64 {
        return Err(Exception::throw_message(ctx, "Missing model digest"));
    }
    read(ctx, reader, name, sha)
}

// Copy before returning to JS. No access to typed-array memory survives a JS call.
fn copy(ctx: &Ctx, data: &TypedArray<u8>) -> Result<Vec<u8>> {
    unsafe { data.as_bytes() }
        .map(<[u8]>::to_vec)
        .ok_or_else(|| Exception::throw_message(ctx, "Detached buffer"))
}

fn open<'js>(ctx: Ctx<'js>, bytes: Vec<u8>) -> Result<Object<'js>> {
    let model = Rc::new(RefCell::new(checked(&ctx, Model::new(bytes))?));
    let obj = Object::new(ctx.clone())?;
    obj.set(
        "header",
        TypedArray::new_copy(ctx, model.borrow().header())?,
    )?;
    let m = model.clone();
    obj.set(
        "load",
        Func::from(move |ctx: Ctx<'js>, data: TypedArray<'js, u8>| {
            let bytes = copy(&ctx, &data)?;
            checked(&ctx, m.borrow_mut().load(bytes))
        }),
    )?;
    let m = model.clone();
    obj.set(
        "embed",
        Func::from(move |ctx: Ctx<'js>, ids: Vec<u32>, cls: bool| {
            let out = checked(&ctx, m.borrow_mut().embed(&ids, cls))?;
            TypedArray::new(ctx, out)
        }),
    )?;
    let m = model.clone();
    obj.set(
        "decide",
        Func::from(
            move |ctx: Ctx<'js>, ids: Vec<u32>, pos: Vec<u32>, loops: usize, eps: f32| {
                let out = checked(&ctx, m.borrow_mut().decide(&ids, &pos, loops, eps))?;
                TypedArray::new(ctx, out)
            },
        ),
    )?;
    obj.set(
        "spans",
        Func::from(
            move |ctx: Ctx<'js>,
                  ids: Vec<u32>,
                  types: Vec<u32>,
                  fields: Vec<u32>,
                  params: Vec<u32>| {
                let out = checked(
                    &ctx,
                    model.borrow_mut().spans(&ids, &types, &fields, &params),
                )?;
                TypedArray::new(ctx, out)
            },
        ),
    )?;
    Ok(obj)
}

// PLTC v1 stores dense projection and classifier matrices. Accumulate in f64
// like JS Number so that rounding still happens at the same Float32Array writes.
fn affine<'js>(
    ctx: Ctx<'js>,
    weights: TypedArray<'js, f32>,
    input: TypedArray<'js, f32>,
    bias: TypedArray<'js, f32>,
) -> Result<TypedArray<'js, f64>> {
    let width = input.len();
    if width == 0
        || !weights.len().is_multiple_of(width)
        || (bias.len() != 0 && bias.len() != weights.len() / width)
    {
        return Err(Exception::throw_message(
            &ctx,
            "Invalid cartridge projection dimensions",
        ));
    }
    // SAFETY: only internal, attached Float32Arrays reach here. No JS is
    // executed while the read-only slices are alive.
    let result: Vec<f64> = unsafe {
        let x = input.as_slice();
        let b = bias.as_slice();
        weights
            .as_slice()
            .chunks_exact(width)
            .enumerate()
            .map(|(i, row)| {
                let start = b.get(i).copied().unwrap_or(0.) as f64;
                row.iter()
                    .zip(x)
                    .fold(start, |sum, (&w, &v)| sum + w as f64 * v as f64)
            })
            .collect()
    };
    TypedArray::new(ctx, result)
}

fn register<'js>(ctx: Ctx<'js>, reader: Reader) -> Result<()> {
    let read_file = Rc::new(reader);
    let files = read_file.clone();
    let g = ctx.globals();
    g.set("nativeAffine", Func::from(affine))?;
    g.set(
        "nativeOpen",
        Func::from(move |ctx: Ctx<'js>, name: String, sha: String| {
            let bytes = model_bytes(&ctx, &files, &name, &sha)?;
            open(ctx, bytes)
        }),
    )?;
    g.set(
        "nativeRead",
        Func::from(move |ctx: Ctx<'js>, name: String, sha: String| {
            let bytes = read(&ctx, &read_file, &name, &sha)?;
            TypedArray::new(ctx, bytes)
        }),
    )?;
    g.set(
        "nativeDecode",
        Func::from(|ctx: Ctx<'js>, data: TypedArray<'js, u8>| {
            String::from_utf8(copy(&ctx, &data)?)
                .map_err(|_| Exception::throw_message(&ctx, "Invalid UTF-8"))
        }),
    )?;
    g.set(
        "nativeEncode",
        Func::from(|ctx: Ctx<'js>, value: String| TypedArray::new(ctx, value.into_bytes())),
    )?;
    ctx.eval::<(), _>(include_str!("../../dist/policy.js"))
}

impl Policy {
    pub fn new(reader: Reader) -> std::result::Result<Self, String> {
        let runtime = Runtime::new().map_err(|e| e.to_string())?;
        runtime.set_max_stack_size(4 << 20);
        let context = Context::full(&runtime).map_err(|e| e.to_string())?;
        context.with(|ctx| {
            register(ctx.clone(), reader)
                .catch(&ctx)
                .map_err(|e| e.to_string())
        })?;
        Ok(Self(context))
    }

    pub fn run(&self, json: String) -> std::result::Result<String, String> {
        self.0.with(|ctx| {
            let run = || -> Result<String> {
                let dispatch: Function = ctx.globals().get("funcsRequest")?;
                let reply: Promise = dispatch.call((json,))?;
                reply.finish()
            };
            run().catch(&ctx).map_err(|e| e.to_string())
        })
    }
}
