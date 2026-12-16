use block2::RcBlock;
use objc2_app_kit::{
    NSViewFrameDidChangeNotification, NSWindow, NSWindowButton, NSWindowStyleMask,
};
use objc2_foundation::{NSNotificationCenter, NSRunLoop};
use std::{cell::Cell, rc::Rc};

// Match the center of the shared 36pt header inside the 4pt inset and 1pt border.
pub const HEADER_CENTER: f64 = 4.0 + 1.0 + 36.0 / 2.0;

// AppKit can restore its default title bar height when the window loses focus
// or the screen sharing indicator disappears, without a window resize.
pub fn keep_aligned(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    // Setup runs on the main thread. The main window lives until process exit.
    let native = unsafe { &*window.ns_window()?.cast::<NSWindow>() };
    let Some(button) = native.standardWindowButton(NSWindowButton::CloseButton) else {
        return Ok(());
    };
    // Use the same title bar container as Tao's traffic_light_position.
    let Some(bar) = (unsafe { button.superview().and_then(|v| v.superview()) }) else {
        return Ok(());
    };
    bar.setPostsFrameChangedNotifications(true);
    let observed = bar.clone();
    // Wait for AppKit to finish laying out both the container and its buttons.
    // Adjusting the frame synchronously during a resize can shift the top edge.
    let pending = Rc::new(Cell::new(false));
    let queued = pending.clone();
    let align = RcBlock::new(move || {
        let Some(window) = bar.window() else { return };
        if !window.styleMask().contains(NSWindowStyleMask::FullScreen) {
            let rect = button.convertRect_toView(button.bounds(), None);
            let center = window.frame().size.height - rect.origin.y - rect.size.height / 2.0;
            let delta = HEADER_CENTER - center;
            let mut frame = bar.frame();
            if delta.abs() >= 0.5 && delta.abs() <= rect.size.height {
                frame.origin.y -= delta;
                frame.size.height += delta;
                bar.setFrame(frame);
            }
        }
        queued.set(false);
    });
    align.call(());
    let callback = RcBlock::new(move |_| {
        if !pending.replace(true) {
            unsafe { NSRunLoop::mainRunLoop().performBlock(&align) };
        }
    });
    // The notification center retains this observer for the single main window.
    // AppKit delivers frame changes synchronously on the main thread.
    unsafe {
        let _observer = NSNotificationCenter::defaultCenter()
            .addObserverForName_object_queue_usingBlock(
                Some(NSViewFrameDidChangeNotification),
                Some(&observed),
                None,
                &callback,
            );
    }
    Ok(())
}
