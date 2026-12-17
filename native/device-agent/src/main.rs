#[cfg(target_os = "macos")]
mod apps;
mod gesture;
use serde_json::{json, Value};
use std::io::{self, Read};
#[cfg(target_os = "macos")]
mod mac {
    use super::*;
    use std::{ffi::c_void, ptr};
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct Point {
        x: f64,
        y: f64,
    }
    #[link(name = "ApplicationServices", kind = "framework")]
    extern "C" {
        fn AXIsProcessTrusted() -> bool;
        fn AXUIElementCreateSystemWide() -> *mut c_void;
        fn AXUIElementCopyAttributeValue(
            element: *const c_void,
            name: *const c_void,
            value: *mut *const c_void,
        ) -> i32;
        fn AXUIElementCopyElementAtPosition(
            root: *mut c_void,
            x: f32,
            y: f32,
            out: *mut *mut c_void,
        ) -> i32;
        fn AXUIElementGetPid(element: *const c_void, pid: *mut i32) -> i32;

        fn CGEventCreate(source: *const c_void) -> *mut c_void;
        fn CGEventGetLocation(event: *const c_void) -> Point;
        fn CGEventSetLocation(event: *mut c_void, point: Point);
        fn CGEventCreateMouseEvent(
            source: *const c_void,
            kind: u32,
            point: Point,
            button: u32,
        ) -> *mut c_void;
        fn CGEventSetIntegerValueField(event: *mut c_void, field: u32, value: i64);
        #[cfg(test)]
        fn CGEventGetIntegerValueField(event: *const c_void, field: u32) -> i64;
        fn CGEventCreateScrollWheelEvent(
            source: *const c_void,
            units: u32,
            count: u32,
            wheel1: i32,
            ...
        ) -> *mut c_void;
        fn CGEventPost(tap: u32, event: *const c_void);
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFRelease(value: *const c_void);
        fn CFStringCreateWithCString(
            allocator: *const c_void,
            text: *const i8,
            encoding: u32,
        ) -> *mut c_void;
    }
    pub fn focused() -> i32 {
        let frontmost = crate::apps::frontmost_pid();
        if frontmost > 0 {
            return frontmost;
        }
        unsafe {
            let sys = AXUIElementCreateSystemWide();
            let attr = CFStringCreateWithCString(
                ptr::null(),
                b"AXFocusedApplication\0".as_ptr() as *const i8,
                0x08000100,
            );
            let mut app = ptr::null();
            let mut pid = 0;
            if !sys.is_null()
                && !attr.is_null()
                && AXUIElementCopyAttributeValue(sys, attr, &mut app) == 0
                && !app.is_null()
            {
                AXUIElementGetPid(app, &mut pid);
                CFRelease(app);
            }
            if !sys.is_null() {
                CFRelease(sys)
            }
            if !attr.is_null() {
                CFRelease(attr)
            }
            pid
        }
    }
    fn release_mouse(button: u32, count: i64, expected: Option<Point>) {
        unsafe {
            let event = CGEventCreate(ptr::null());
            if event.is_null() {
                return;
            }
            let point = expected.unwrap_or_else(|| CGEventGetLocation(event));
            CFRelease(event);
            let kind = match button {
                1 => 4,
                2 => 26,
                _ => 2,
            };
            let up = CGEventCreateMouseEvent(ptr::null(), kind, point, button);
            if !up.is_null() {
                CGEventSetIntegerValueField(up, 1, count);
                CGEventPost(0, up);
                CFRelease(up);
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
        }
    }
    fn hit(x: f64, y: f64, pid: i32) -> bool {
        unsafe {
            let root = AXUIElementCreateSystemWide();
            if root.is_null() {
                return false;
            }
            let mut node = ptr::null_mut();
            let mut owner = 0;
            let ok = AXUIElementCopyElementAtPosition(root, x as f32, y as f32, &mut node) == 0
                && !node.is_null()
                && AXUIElementGetPid(node, &mut owner) == 0
                && owner == pid;
            if !node.is_null() {
                CFRelease(node);
            }
            CFRelease(root);
            ok
        }
    }
    pub fn perform(v: &Value) -> Result<(), String> {
        if !unsafe { AXIsProcessTrusted() } {
            return Err("需要辅助功能权限".into());
        }
        let fence = v["fence_file"].as_str().ok_or("missing fence")?;
        let generation = v["generation"].as_str().ok_or("missing generation")?;
        let valid = || {
            let active = focused();
            v["args"]["target_pid"].as_i64() == Some(active as i64)
                && active > 0
                && std::fs::read_to_string(fence).ok().as_deref() == Some(generation)
        };
        let post = |event: *mut c_void| -> Result<(), String> {
            if event.is_null() {
                return Err("native event unavailable".into());
            }
            if !valid() {
                unsafe { CFRelease(event) };
                return Err("stale input generation".into());
            }
            unsafe {
                CGEventPost(0, event);
                CFRelease(event)
            };
            Ok(())
        };
        let args = &v["args"];
        let pid = args["target_pid"].as_i64().ok_or("missing target")? as i32;
        for (x, y) in [("x", "y"), ("from_x", "from_y"), ("to_x", "to_y")] {
            if let (Some(a), Some(b)) = (args[x].as_f64(), args[y].as_f64()) {
                if !hit(a, b, pid) {
                    return Err("outside selected app".into());
                }
            }
        }
        match v["name"].as_str().unwrap_or("") {
            "computer_drag" => {
                let from = (
                    args["from_x"].as_f64().ok_or("missing from_x")?,
                    args["from_y"].as_f64().ok_or("missing from_y")?,
                );
                let to = (
                    args["to_x"].as_f64().ok_or("missing to_x")?,
                    args["to_y"].as_f64().ok_or("missing to_y")?,
                );
                let points = crate::gesture::path(
                    from,
                    to,
                    args["duration_ms"].as_u64().ok_or("missing duration")?,
                )?;
                post(unsafe {
                    CGEventCreateMouseEvent(
                        ptr::null(),
                        1,
                        Point {
                            x: from.0,
                            y: from.1,
                        },
                        0,
                    )
                })?;
                let last = std::cell::Cell::new(Point {
                    x: from.0,
                    y: from.1,
                });
                let _release = crate::gesture::Release::new(|| {
                    release_mouse(0, 1, if valid() { Some(last.get()) } else { None })
                });
                for (x, y) in points {
                    std::thread::sleep(std::time::Duration::from_millis(10));
                    post(unsafe { CGEventCreateMouseEvent(ptr::null(), 6, Point { x, y }, 0) })?;
                    last.set(Point { x, y });
                }
            }
            "computer_click" | "computer_move" | "computer_scroll" => {
                let x = args["x"].as_f64().ok_or("missing x")?;
                let y = args["y"].as_f64().ok_or("missing y")?;
                if !(0.0..=20000.0).contains(&x) || !(0.0..=20000.0).contains(&y) {
                    return Err("invalid coordinate".into());
                }
                let pid = args["target_pid"].as_i64().ok_or("missing target")? as i32;
                for (x, y) in [("x", "y"), ("from_x", "from_y"), ("to_x", "to_y")] {
                    if let (Some(a), Some(b)) = (args[x].as_f64(), args[y].as_f64()) {
                        if !hit(a, b, pid) {
                            return Err("outside selected app".into());
                        }
                    }
                }
                match v["name"].as_str().unwrap_or("") {
                    "computer_move" => {
                        post(unsafe { CGEventCreateMouseEvent(ptr::null(), 5, Point { x, y }, 0) })?
                    }
                    "computer_scroll" => {
                        let dx = args["delta_x"].as_i64().ok_or("missing delta_x")?;
                        let dy = args["delta_y"].as_i64().ok_or("missing delta_y")?;
                        if !(-2000..=2000).contains(&dx) || !(-2000..=2000).contains(&dy) {
                            return Err("scroll limit".into());
                        }
                        post(unsafe {
                            CGEventCreateMouseEvent(ptr::null(), 5, Point { x, y }, 0)
                        })?;
                        std::thread::sleep(std::time::Duration::from_millis(20));
                        let event = unsafe {
                            CGEventCreateScrollWheelEvent(ptr::null(), 0, 2, -dy as i32, -dx as i32)
                        };
                        if event.is_null() {
                            return Err("scroll event unavailable".into());
                        }
                        unsafe {
                            CGEventSetLocation(event, Point { x, y });
                        }
                        post(event)?;
                        std::thread::sleep(std::time::Duration::from_millis(20));
                    }
                    _ => {
                        let (button, down, _up) = match args["button"].as_str().unwrap_or("left") {
                            "left" => (0, 1, 2),
                            "right" => (1, 3, 4),
                            "middle" => (2, 25, 26),
                            _ => return Err("invalid button".into()),
                        };
                        let count = args["count"].as_i64().unwrap_or(1);
                        if !(1..=2).contains(&count) {
                            return Err("invalid click count".into());
                        }
                        for click in 1..=count {
                            if click > 1 {
                                std::thread::sleep(std::time::Duration::from_millis(60));
                            }
                            let event = unsafe {
                                CGEventCreateMouseEvent(ptr::null(), down, Point { x, y }, button)
                            };
                            if event.is_null() {
                                return Err("event unavailable".into());
                            }
                            unsafe {
                                CGEventSetIntegerValueField(event, 1, click);
                            }
                            post(event)?;
                            let _release = crate::gesture::Release::new(|| {
                                release_mouse(
                                    button,
                                    click,
                                    if valid() { Some(Point { x, y }) } else { None },
                                )
                            });
                            std::thread::sleep(std::time::Duration::from_millis(20));
                        }
                    }
                }
            }
            _ => return Err("unknown operation".into()),
        };
        Ok(())
    }
    #[cfg(test)]
    mod native_tests {
        use super::*;
        #[test]
        fn scroll_constructor_preserves_both_pixel_axes() {
            unsafe {
                let event = CGEventCreateScrollWheelEvent(ptr::null(), 0, 2, -180i32, -120i32);
                assert!(!event.is_null());
                assert_eq!(CGEventGetIntegerValueField(event, 96), -180);
                assert_eq!(CGEventGetIntegerValueField(event, 97), -120);
                CFRelease(event);
            }
        }
    }
    pub fn trusted() -> bool {
        unsafe { AXIsProcessTrusted() }
    }
}
#[cfg(target_os = "macos")]
fn capabilities() -> Value {
    let pid = mac::focused();
    json!({"accessibility":mac::trusted(),"target_pid":pid,"bundle_id":apps::bundle(pid)})
}

// This pipe accepts only fresh, read-only probes. Never dispatch input from it.
#[cfg(target_os = "macos")]
fn probe_session() {
    use std::io::{BufRead, Write};
    let mut out = io::stdout().lock();
    for line in io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        let Ok(request) = serde_json::from_str::<Value>(&line) else { break };
        let Some(id) = request["id"].as_u64() else { break };
        if request["name"] != "capabilities" || request.as_object().map(|o| o.len()) != Some(2) {
            break;
        }
        let reply = json!({"id":id,"ok":true,"value":capabilities()});
        if writeln!(out, "{reply}").and_then(|_| out.flush()).is_err() {
            break;
        }
    }
}

fn main() {
    #[cfg(target_os = "macos")]
    if std::env::args().nth(1).as_deref() == Some("--session") {
        return probe_session();
    }
    let mut input = String::new();
    if io::stdin().take(40000).read_to_string(&mut input).is_err() {
        return;
    }
    let value: Value = serde_json::from_str(&input).unwrap_or(Value::Null);
    #[cfg(target_os = "macos")]
    let result = if value["name"] == "return_focus" {
        let restored = apps::return_focus(
            value["owner"].as_i64().unwrap_or(0) as i32,
            value["pid"].as_i64().unwrap_or(0) as i32,
            value["bundle"].as_str().unwrap_or(""),
        );
        Ok(json!({"restored":restored}))
    } else if value["name"] == "capabilities" {
        Ok(capabilities())
    } else {
        mac::perform(&value)
            .map(|_| json!({"executed":true,"bundle_id":apps::bundle(mac::focused())}))
    };
    #[cfg(not(target_os = "macos"))]
    let result: Result<Value, String> = {
        let _ = value;
        Err("macOS required".into())
    };
    println!(
        "{}",
        match result {
            Ok(value) => json!({"ok":true,"value":value}),
            Err(error) => json!({"ok":false,"error":error}),
        }
    );
}
