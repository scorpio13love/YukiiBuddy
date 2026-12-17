/// Scope-owned releases run even on error or unwind. A release never presses input.
pub struct Release<F: FnOnce()>(Option<F>);
impl<F: FnOnce()> Release<F> {
    pub fn new(f: F) -> Self {
        Self(Some(f))
    }
}
impl<F: FnOnce()> Drop for Release<F> {
    fn drop(&mut self) {
        if let Some(f) = self.0.take() {
            f();
        }
    }
}
pub fn path(from: (f64, f64), to: (f64, f64), duration: u64) -> Result<Vec<(f64, f64)>, String> {
    if !(100..=2000).contains(&duration)
        || [from.0, from.1, to.0, to.1]
            .iter()
            .any(|n| !n.is_finite() || !(0.0..=20000.0).contains(n))
    {
        return Err("invalid drag".into());
    }
    let steps = duration / 10;
    Ok((1..=steps)
        .map(|i| {
            let t = i as f64 / steps as f64;
            (from.0 + (to.0 - from.0) * t, from.1 + (to.1 - from.1) * t)
        })
        .collect())
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;
    #[test]
    fn bounded_path() {
        let p = path((10., 20.), (110., 220.), 500).unwrap();
        assert_eq!(p.len(), 50);
        assert_eq!(p.last(), Some(&(110., 220.)));
        assert!(path((0., 0.), (1., 1.), 2001).is_err());
        assert!(path((f64::NAN, 0.), (1., 1.), 100).is_err());
    }
    #[test]
    fn release_on_cancel_and_unwind() {
        let n = Cell::new(0);
        let action = || -> Result<(), ()> {
            let _held = Release::new(|| n.set(n.get() + 1));
            Err(())
        };
        assert!(action().is_err());
        assert_eq!(n.get(), 1);
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _held = Release::new(|| n.set(n.get() + 1));
            panic!("cancel");
        }));
        assert_eq!(n.get(), 2);
    }
}
