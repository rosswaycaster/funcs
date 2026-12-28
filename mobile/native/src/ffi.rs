// The C caller owns each engine and response. free must not race a request.
use crate::Engine;
use std::ffi::{c_char, CStr, CString};

#[no_mangle]
pub unsafe extern "C" fn funcs_new(directory: *const c_char) -> *mut Engine {
    if directory.is_null() {
        return std::ptr::null_mut();
    }
    let Ok(path) = CStr::from_ptr(directory).to_str() else {
        return std::ptr::null_mut();
    };
    Box::into_raw(Box::new(Engine::from_dir(path.into())))
}

#[no_mangle]
pub unsafe extern "C" fn funcs_request(engine: *const Engine, json: *const c_char) -> *mut c_char {
    if engine.is_null() || json.is_null() {
        return std::ptr::null_mut();
    }
    let Ok(input) = CStr::from_ptr(json).to_str() else {
        return std::ptr::null_mut();
    };
    let result = (*engine).request(input.to_owned());
    CString::new(result).map_or(std::ptr::null_mut(), CString::into_raw)
}

#[no_mangle]
pub unsafe extern "C" fn funcs_string_free(json: *mut c_char) {
    if !json.is_null() {
        drop(CString::from_raw(json));
    }
}

#[no_mangle]
pub unsafe extern "C" fn funcs_free(engine: *mut Engine) {
    if !engine.is_null() {
        drop(Box::from_raw(engine));
    }
}
