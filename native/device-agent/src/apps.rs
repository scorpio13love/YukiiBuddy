//! Fixed AppKit lookups; launch arguments never pass through a shell.
use std::{
    ffi::{c_char, c_void, CStr, CString},
    mem::transmute,
};
type Id = *mut c_void;
#[link(name = "AppKit", kind = "framework")]
extern "C" {}
#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    static kCFRunLoopDefaultMode: *const c_void;
    fn CFRunLoopRunInMode(mode: *const c_void, seconds: f64, return_after_source: bool) -> i32;
}
#[link(name = "objc")]
extern "C" {
    fn objc_getClass(name: *const c_char) -> Id;
    fn sel_registerName(name: *const c_char) -> Id;
    fn objc_msgSend();
}
unsafe fn selector(s: &str) -> Id {
    sel_registerName(CString::new(s).unwrap().as_ptr())
}
unsafe fn class(s: &str) -> Id {
    objc_getClass(CString::new(s).unwrap().as_ptr())
}
unsafe fn send(o: Id, s: &str) -> Id {
    let f: unsafe extern "C" fn(Id, Id) -> Id = transmute(objc_msgSend as *const ());
    f(o, selector(s))
}
struct Pool(Id);
impl Drop for Pool {
    fn drop(&mut self) {
        unsafe {
            send(self.0, "drain");
        }
    }
}
fn pool() -> Pool {
    unsafe { Pool(send(send(class("NSAutoreleasePool"), "alloc"), "init")) }
}

/// NSWorkspace is the authoritative frontmost process; AX focus may be temporarily unavailable.
pub fn frontmost_pid() -> i32 {
    let _pool = pool();
    unsafe {
        // NSWorkspace updates frontmostApplication through main-run-loop notifications.
        CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.001, true);
        let ws = send(class("NSWorkspace"), "sharedWorkspace");
        let application = send(ws, "frontmostApplication");
        if application.is_null() {
            return 0;
        }
        let f: unsafe extern "C" fn(Id, Id) -> i32 = transmute(objc_msgSend as *const ());
        f(application, selector("processIdentifier"))
    }
}

pub fn bundle(pid: i32) -> String {
    let _pool = pool();
    unsafe {
        let f: unsafe extern "C" fn(Id, Id, i32) -> Id = transmute(objc_msgSend as *const ());
        let app = f(
            class("NSRunningApplication"),
            selector("runningApplicationWithProcessIdentifier:"),
            pid,
        );
        if app.is_null() {
            return String::new();
        }
        let name = send(app, "bundleIdentifier");
        if name.is_null() {
            return String::new();
        }
        let p = send(name, "UTF8String") as *const c_char;
        if p.is_null() {
            return String::new();
        }
        CStr::from_ptr(p).to_string_lossy().into_owned()
    }
}

/// Return focus only from our own confirmation UI. Never pull it from a third app.
pub fn return_focus(owner: i32, target: i32, expected: &str) -> bool {
    if owner <= 0
        || target <= 0
        || expected.is_empty()
        || bundle(target) != expected
        || frontmost_pid() != owner
    {
        return false;
    }
    let _pool = pool();
    unsafe {
        let get: unsafe extern "C" fn(Id, Id, i32) -> Id = transmute(objc_msgSend as *const ());
        let app = get(
            class("NSRunningApplication"),
            selector("runningApplicationWithProcessIdentifier:"),
            target,
        );
        if app.is_null() {
            return false;
        }
        let activate: unsafe extern "C" fn(Id, Id, usize) -> bool =
            transmute(objc_msgSend as *const ());
        activate(app, selector("activateWithOptions:"), 2)
    }
}
