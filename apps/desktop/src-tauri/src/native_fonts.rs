//! OS 에 설치된 고정폭 글꼴. 목록과 얼굴의 위치만 찾고, 파일 내용은 `font_face_file` 이 읽는다.
//!
//! WKWebView 는 사용자가 설치한 글꼴을 CSS 이름으로 쓰지 못하게 하므로 셸이 파일을 읽어 넘긴다.

use std::path::PathBuf;

use serde::Deserialize;

/// 화면이 쓰는 네 가지 모양
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum CodeFontStyle {
    Regular,
    Bold,
    Italic,
    BoldItalic,
}

/// 설치된 얼굴 하나. `weight` 는 -1(가장 가늚)~1, 보통 0·굵게 0.4
#[derive(Debug, Clone, PartialEq)]
pub struct Face {
    pub postscript: String,
    pub path: PathBuf,
    pub italic: bool,
    /// 넓거나 좁게 변형한 얼굴 (같은 패밀리에 보통 폭이 있으면 그쪽을 쓴다)
    pub stretched: bool,
    pub weight: f64,
}

/// 보통과 굵게를 가르는 굵기. 이보다 굵은 얼굴만 굵게로, 얇은 얼굴만 기울임으로 쓴다
const BOLD_FROM: f64 = 0.2;

/// 얼굴들에서 모양에 가장 가까운 것을 고른다. 보통 모양은 굵기를 가리지 않고 하나는 고르고, 나머지 모양은 맞는 얼굴이 없으면
/// 고르지 않는다(웹뷰가 보통 모양으로 흉내 낸다)
pub fn pick(faces: &[Face], style: CodeFontStyle) -> Option<&Face> {
    let (italic, target) = match style {
        CodeFontStyle::Regular => (false, 0.0),
        CodeFontStyle::Bold => (false, 0.4),
        CodeFontStyle::Italic => (true, 0.0),
        CodeFontStyle::BoldItalic => (true, 0.4),
    };
    faces
        .iter()
        .filter(|face| face.italic == italic)
        .filter(|face| {
            style == CodeFontStyle::Regular || (target > 0.0) == (face.weight >= BOLD_FROM)
        })
        .min_by(|a, b| {
            let distance = |face: &Face| (face.weight - target).abs();
            a.stretched
                .cmp(&b.stretched)
                .then(distance(a).total_cmp(&distance(b)))
                .then(a.postscript.len().cmp(&b.postscript.len()))
        })
}

#[cfg(target_os = "macos")]
mod mac {
    use super::Face;
    use objc2::rc::{Retained, autoreleasepool};
    use objc2::runtime::AnyObject;
    use objc2_app_kit::{
        NSFont, NSFontCollection, NSFontDescriptor, NSFontDescriptorSymbolicTraits as Traits,
    };
    use objc2_foundation::{NSDictionary, NSNumber, NSString, NSURL};
    use std::collections::BTreeMap;
    use std::path::PathBuf;

    // 상수 심볼(NSFontFamilyAttribute 등)은 읽는 데 unsafe 가 필요해 같은 값의 문자열을 쓴다
    const FAMILY: &str = "NSFontFamilyAttribute";
    const FILE_URL: &str = "NSCTFontFileURLAttribute";
    const TRAITS: &str = "NSCTFontTraitsAttribute";
    const WEIGHT: &str = "NSCTFontWeightTrait";
    /// 파일에서 얼굴을 꺼낼 수 있는 형식
    const EXTENSIONS: [&str; 4] = ["ttf", "otf", "ttc", "otc"];
    /// 폭을 견줄 글리프 이름. 아이콘 폭이 달라 고정폭 표시가 빠진 글꼴(Nerd Font 등)도 이 글자들의 폭은 같다
    const PROBES: [&str; 5] = ["i", "W", "m", "zero", "period"];

    /// 글꼴 속성 하나
    fn attribute(descriptor: &NSFontDescriptor, key: &str) -> Option<Retained<AnyObject>> {
        descriptor.objectForKey(&NSString::from_str(key))
    }

    /// 패밀리 이름
    fn family_of(descriptor: &NSFontDescriptor) -> Option<String> {
        let name = attribute(descriptor, FAMILY)?.downcast::<NSString>().ok()?;
        Some(name.to_string())
    }

    /// 굵기. 정보가 없으면 굵게 표시로 어림한다
    fn weight_of(descriptor: &NSFontDescriptor) -> f64 {
        let weight = attribute(descriptor, TRAITS)
            .and_then(|traits| traits.downcast::<NSDictionary>().ok())
            .and_then(|traits| traits.objectForKey(&NSString::from_str(WEIGHT)))
            .and_then(|weight| weight.downcast::<NSNumber>().ok());
        match weight {
            Some(weight) => weight.doubleValue(),
            None if descriptor.symbolicTraits().contains(Traits::TraitBold) => 0.4,
            None => 0.0,
        }
    }

    /// 얼굴 하나의 정보. 파일이 없거나 다루지 않는 형식이면 없다
    fn face_of(descriptor: &NSFontDescriptor) -> Option<Face> {
        let url = attribute(descriptor, FILE_URL)?.downcast::<NSURL>().ok()?;
        let path = PathBuf::from(url.path()?.to_string());
        let extension = path.extension()?.to_str()?.to_ascii_lowercase();
        if !EXTENSIONS.contains(&extension.as_str()) {
            return None;
        }
        let traits = descriptor.symbolicTraits();
        Some(Face {
            postscript: descriptor.postscriptName()?.to_string(),
            path,
            italic: traits.contains(Traits::TraitItalic),
            stretched: traits.contains(Traits::TraitExpanded)
                || traits.contains(Traits::TraitCondensed),
            weight: weight_of(descriptor),
        })
    }

    /// 영문 폭이 모두 같은지. 글리프 이름이 없는 글꼴은 알 수 없어 아니라고 본다
    fn same_advances(descriptor: &NSFontDescriptor) -> bool {
        let Some(font) = NSFont::fontWithDescriptor_size(descriptor, 1000.0) else {
            return false;
        };
        let mut widths = PROBES.iter().map(|name| {
            let glyph = font.glyphWithName(&NSString::from_str(name));
            (glyph != 0).then(|| font.advancementForGlyph(glyph).width.round() as i64)
        });
        match widths.next() {
            Some(Some(first)) if first > 0 => widths.all(|width| width == Some(first)),
            _ => false,
        }
    }

    /// 한 패밀리의 쓸 수 있는 얼굴들. 고정폭이 아니거나 보통 모양이 없으면 비어 있다
    fn usable_faces(descriptors: &[Retained<NSFontDescriptor>]) -> Vec<Face> {
        let monospaced = descriptors
            .iter()
            .any(|d| d.symbolicTraits().contains(Traits::TraitMonoSpace))
            || descriptors
                .iter()
                .find(|d| !d.symbolicTraits().contains(Traits::TraitItalic))
                .is_some_and(|d| same_advances(d));
        if !monospaced {
            return Vec::new();
        }
        let faces: Vec<Face> = descriptors.iter().filter_map(|d| face_of(d)).collect();
        if super::pick(&faces, super::CodeFontStyle::Regular).is_none() {
            return Vec::new();
        }
        faces
    }

    /// 설치된 고정폭 글꼴 패밀리 (이름순)
    pub fn monospaced_families() -> Vec<String> {
        autoreleasepool(|_| {
            let collection = NSFontCollection::fontCollectionWithAllAvailableDescriptors();
            let Some(all) = collection.matchingDescriptors() else {
                return Vec::new();
            };
            let mut families: BTreeMap<String, Vec<Retained<NSFontDescriptor>>> = BTreeMap::new();
            for descriptor in all.iter() {
                // 점으로 시작하는 패밀리는 시스템이 숨긴 글꼴이다
                if let Some(family) = family_of(&descriptor)
                    && !family.starts_with('.')
                {
                    families.entry(family).or_default().push(descriptor);
                }
            }
            families
                .into_iter()
                .filter(|(_, descriptors)| !usable_faces(descriptors).is_empty())
                .map(|(family, _)| family)
                .collect()
        })
    }

    /// 이름이 정확히 같은 고정폭 패밀리의 얼굴들. 목록에 나오지 않는 이름이면 비어 있다
    pub fn faces(family: &str) -> Vec<Face> {
        if family.starts_with('.') {
            return Vec::new();
        }
        autoreleasepool(|_| {
            let collection = NSFontCollection::fontCollectionWithAllAvailableDescriptors();
            let Some(found) = collection.matchingDescriptorsForFamily(&NSString::from_str(family))
            else {
                return Vec::new();
            };
            let descriptors: Vec<Retained<NSFontDescriptor>> = found
                .iter()
                .filter(|d| family_of(d).as_deref() == Some(family))
                .collect();
            usable_faces(&descriptors)
        })
    }
}
#[cfg(target_os = "macos")]
pub use mac::{faces, monospaced_families};

#[cfg(not(target_os = "macos"))]
/// 글꼴 조회를 지원하지 않는 플랫폼에서는 고를 글꼴이 없다.
pub fn monospaced_families() -> Vec<String> {
    Vec::new()
}
#[cfg(not(target_os = "macos"))]
/// 글꼴 조회를 지원하지 않는 플랫폼에서는 읽을 얼굴이 없다.
pub fn faces(_family: &str) -> Vec<Face> {
    Vec::new()
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    fn face(name: &str, italic: bool, weight: f64) -> Face {
        Face {
            postscript: name.into(),
            path: PathBuf::from(name),
            italic,
            stretched: false,
            weight,
        }
    }

    fn picked(faces: &[Face], style: CodeFontStyle) -> Option<String> {
        pick(faces, style).map(|f| f.postscript.clone())
    }

    #[test]
    fn picks_the_nearest_weight_and_slant() {
        let faces = [
            face("Thin", false, -0.6),
            face("Medium", false, 0.2),
            face("Regular", false, 0.0),
            face("ExtraBold", false, 0.6),
            face("Bold", false, 0.4),
            face("Italic", true, 0.0),
            face("BoldItalic", true, 0.4),
        ];
        assert_eq!(picked(&faces, CodeFontStyle::Regular).unwrap(), "Regular");
        assert_eq!(picked(&faces, CodeFontStyle::Bold).unwrap(), "Bold");
        assert_eq!(picked(&faces, CodeFontStyle::Italic).unwrap(), "Italic");
        assert_eq!(
            picked(&faces, CodeFontStyle::BoldItalic).unwrap(),
            "BoldItalic"
        );
    }

    #[test]
    fn missing_styles_are_left_to_the_web_view() {
        let light = [face("Light", false, -0.4)];
        assert_eq!(picked(&light, CodeFontStyle::Regular).unwrap(), "Light");
        assert_eq!(picked(&light, CodeFontStyle::Bold), None);
        assert_eq!(picked(&light, CodeFontStyle::Italic), None);
        let italic_only = [face("BoldItalic", true, 0.4)];
        assert_eq!(picked(&italic_only, CodeFontStyle::Regular), None);
        assert_eq!(picked(&italic_only, CodeFontStyle::Italic), None);
    }

    #[test]
    fn normal_width_wins_over_stretched() {
        let mut condensed = face("Cond", false, 0.0);
        condensed.stretched = true;
        let faces = [condensed, face("Book-Regular", false, 0.05)];
        assert_eq!(
            picked(&faces, CodeFontStyle::Regular).unwrap(),
            "Book-Regular"
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn lists_only_monospaced_families_and_refuses_other_names() {
        let families = monospaced_families();
        assert!(families.contains(&"Menlo".to_string()), "{families:?}");
        assert!(!families.contains(&"Helvetica".to_string()));
        assert!(families.iter().all(|f| !f.starts_with('.')));
        for refused in [
            "Helvetica",
            "없는 글꼴",
            "",
            ".SF NS Mono",
            "/System/Library/Fonts/Menlo.ttc",
        ] {
            assert!(faces(refused).is_empty(), "{refused}");
        }
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn menlo_collection_yields_four_distinct_faces() {
        use crate::font_face_file::{MAX_FACE_BYTES, read_face};
        let found = faces("Menlo");
        let mut bytes: Vec<Vec<u8>> = Vec::new();
        for style in [
            CodeFontStyle::Regular,
            CodeFontStyle::Bold,
            CodeFontStyle::Italic,
            CodeFontStyle::BoldItalic,
        ] {
            let face = pick(&found, style).unwrap();
            let mut file = std::fs::File::open(&face.path).unwrap();
            bytes.push(read_face(&mut file, &face.postscript, MAX_FACE_BYTES).unwrap());
        }
        for (i, a) in bytes.iter().enumerate() {
            assert!(!a.starts_with(b"ttcf"));
            assert!(bytes[i + 1..].iter().all(|b| a != b));
        }
    }
}
