//! FluxRT streaming defaults (docs/fluxrt-spec.md). Applied in every process before the core starts.
//! These are defaults, not overrides: users can still pick other values per device.

use hbb_common::config::DEFAULT_DISPLAY_SETTINGS;

const DISPLAY_DEFAULTS: &[(&str, &str)] = &[
    // Viewer-requested frame-rate ceiling. Upstream default is 30, which alone adds up to a full
    // 33 ms frame of waiting; the host's delay-based controller still lowers it on bad links.
    ("custom-fps", "60"),
    // Default to Sharp text ("best") so desktop fonts render crisply out of the box.
    ("image-quality", "best"),
];

/// Frame-rate ceiling to request for a session. Upstream only sends a custom fps when image
/// quality is "custom", so the host would otherwise fall back to its fixed 30 fps.
/// Checks the user's global `custom-fps` option first (30 / 60 / 90 / 120), then falls back to 60.
pub fn session_fps() -> i32 {
    if let Ok(v) = hbb_common::config::Config::get_option("custom-fps").trim().parse::<i32>() {
        if (15..=120).contains(&v) {
            return v;
        }
    }
    hbb_common::config::UserDefaultConfig::load()
        .get("custom-fps")
        .parse::<i32>()
        .map(|v| v.clamp(15, 120))
        .unwrap_or(60)
}

/// Whether the user enabled YUV 4:4:4 true-color crisp text mode globally in Settings.
pub fn session_i444() -> bool {
    hbb_common::config::Config::get_option("i444") == "Y"
}

pub fn apply_defaults() {
    let mut d = DEFAULT_DISPLAY_SETTINGS.write().unwrap();
    for (k, v) in DISPLAY_DEFAULTS {
        d.insert((*k).to_owned(), (*v).to_owned());
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn sixty_fps_default() {
        super::apply_defaults();
        let cfg = hbb_common::config::UserDefaultConfig::load().get("custom-fps");
        assert_eq!(cfg, "60");
    }
}
