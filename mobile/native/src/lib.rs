// Compile the numerical sources directly, without the browser allocator or ABI.
#[cfg(target_os = "android")]
mod android;
#[path = "../../../wasm/fnc2-kernel/src/engine.rs"]
mod engine;
mod ffi;
#[path = "../../../wasm/fnc2-kernel/src/fnc2.rs"]
mod fnc2;
#[path = "../../../wasm/fnc2-kernel/src/math.rs"]
mod math;
mod model;
#[path = "../../../wasm/fnc2-kernel/src/pltc_v2.rs"]
mod pltc_v2;
mod policy;
#[path = "../../../wasm/fnc2-kernel/src/simd.rs"]
mod simd;

use serde_json::json;
use std::{path::PathBuf, sync::mpsc, thread};

type Reader = Box<dyn Fn(&str) -> Result<Vec<u8>, String> + Send>;
type Request = (String, mpsc::Sender<String>);

// Each host owns one worker. All model state and JS values stay on that thread.
pub struct Engine(mpsc::Sender<Request>);

impl Engine {
    pub fn from_dir(root: PathBuf) -> Self {
        Self::start(Box::new(move |name| {
            std::fs::read(root.join(name)).map_err(|e| format!("Cannot read funcs/{name}: {e}"))
        }))
    }

    fn start(read: Reader) -> Self {
        let (tx, rx) = mpsc::channel::<Request>();
        thread::Builder::new()
            .name("funcs".into())
            .stack_size(8 << 20)
            .spawn(move || {
                // A newly spawned pthread does not inherit the Swift queue's QoS.
                // Match the user-initiated queue while servicing interactive calls.
                #[cfg(target_os = "ios")]
                unsafe {
                    extern "C" {
                        fn pthread_set_qos_class_self_np(class: u32, priority: i32) -> i32;
                    }
                    const QOS_CLASS_USER_INITIATED: u32 = 0x19;
                    pthread_set_qos_class_self_np(QOS_CLASS_USER_INITIATED, 0);
                }
                let policy = policy::Policy::new(read);
                for (request, reply) in rx {
                    let result = match &policy {
                        Ok(p) => p.run(request),
                        Err(e) => Err(e.clone()),
                    };
                    let _ = reply
                        .send(result.unwrap_or_else(|error| json!({ "error": error }).to_string()));
                }
            })
            .expect("could not create Funcs worker");
        Self(tx)
    }

    pub fn request(&self, json: String) -> String {
        let (tx, rx) = mpsc::channel();
        let _ = self.0.send((json, tx));
        rx.recv()
            .unwrap_or_else(|_| json!({"error":"Funcs worker stopped"}).to_string())
    }
}
