use crate::Engine;
use jni::{
    objects::{JByteArray, JObject},
    sys::{jbyteArray, jlong},
    JNIEnv,
};
use std::ffi::{c_void, CString};

#[link(name = "android")]
extern "C" {
    fn AAssetManager_fromJava(
        env: *mut jni::sys::JNIEnv,
        manager: jni::sys::jobject,
    ) -> *mut c_void;
    fn AAssetManager_open(manager: *mut c_void, name: *const i8, mode: i32) -> *mut c_void;
    fn AAsset_getLength64(asset: *mut c_void) -> i64;
    fn AAsset_read(asset: *mut c_void, dst: *mut c_void, count: usize) -> i32;
    fn AAsset_close(asset: *mut c_void);
}

struct Asset(*mut c_void);
impl Drop for Asset {
    fn drop(&mut self) {
        unsafe { AAsset_close(self.0) };
    }
}

fn read(manager: usize, name: &str) -> Result<Vec<u8>, String> {
    let path = CString::new(format!("funcs/{name}")).map_err(|e| e.to_string())?;
    // AAssetManager can be shared across threads. Each asset belongs to this call.
    unsafe {
        let ptr = AAssetManager_open(manager as *mut c_void, path.as_ptr().cast(), 2);
        if ptr.is_null() {
            return Err(format!("Missing bundled asset: funcs/{name}"));
        }
        let file = Asset(ptr);
        let len = AAsset_getLength64(file.0);
        if !(1..=64 * 1024 * 1024).contains(&len) {
            return Err(format!("Invalid size for {name}"));
        }
        let mut data = vec![0; len as usize];
        let mut rest = &mut data[..];
        while !rest.is_empty() {
            let count = AAsset_read(file.0, rest.as_mut_ptr().cast(), rest.len());
            if count <= 0 {
                return Err(format!("Cannot read {name}"));
            }
            rest = &mut rest[count as usize..];
        }
        Ok(data)
    }
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_rosswaycaster_funcs_FuncsEngine_nativeCreate(
    env: JNIEnv,
    _this: JObject,
    assets: JObject,
) -> jlong {
    let Ok(owner) = env.new_global_ref(&assets) else {
        return 0;
    };
    let manager = AAssetManager_fromJava(env.get_native_interface(), assets.as_raw()) as usize;
    if manager == 0 {
        return 0;
    }
    let engine = Engine::start(Box::new(move |name| {
        let _keep_alive = &owner;
        read(manager, name)
    }));
    Box::into_raw(Box::new(engine)) as jlong
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_rosswaycaster_funcs_FuncsEngine_nativeRequest(
    env: JNIEnv,
    _this: JObject,
    handle: jlong,
    input: JByteArray,
) -> jbyteArray {
    let Ok(bytes) = env.convert_byte_array(input) else {
        return std::ptr::null_mut();
    };
    let Ok(json) = String::from_utf8(bytes) else {
        return std::ptr::null_mut();
    };
    let Some(engine) = (handle as *const Engine).as_ref() else {
        return std::ptr::null_mut();
    };
    let reply = engine.request(json);
    env.byte_array_from_slice(reply.as_bytes())
        .map_or(std::ptr::null_mut(), |a| a.into_raw())
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_rosswaycaster_funcs_FuncsEngine_nativeFree(
    _env: JNIEnv,
    _this: JObject,
    handle: jlong,
) {
    crate::ffi::funcs_free(handle as *mut Engine)
}
