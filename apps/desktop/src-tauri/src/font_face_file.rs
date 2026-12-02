//! 글꼴 파일에서 얼굴 하나를 단일 sfnt 바이트로 읽는다 (파일 형식만 다루는 순수 코드).
//!
//! 웹뷰의 `FontFace` 는 글꼴 묶음(TTC)을 통째로 받으면 첫 얼굴만 쓴다. 그래서 묶음에서는 PostScript 이름이 맞는 얼굴의 표만
//! 골라 단일 글꼴로 다시 묶는다. 수백 MB 짜리 묶음도 있어 파일을 통째로 읽지 않고 필요한 곳만 찾아 읽는다.

use std::io::{self, Read, Seek, SeekFrom};

/// 얼굴 하나의 크기 상한
pub const MAX_FACE_BYTES: u64 = 32 * 1024 * 1024;
/// 묶음에 든 얼굴 수, 얼굴 하나의 표 수, 이름 표 크기의 상한 (망가진 파일이 큰 할당을 부르지 않게)
const MAX_FACES: u32 = 512;
const MAX_TABLES: u16 = 128;
const MAX_NAME_BYTES: u32 = 1024 * 1024;

const HEADER: usize = 12;
const RECORD: usize = 16;
const TTC: [u8; 4] = *b"ttcf";
const SFNT: [[u8; 4]; 3] = [[0, 1, 0, 0], *b"OTTO", *b"true"];
/// name 표의 PostScript 이름 항목
const POSTSCRIPT_NAME_ID: u16 = 6;

#[derive(Debug, thiserror::Error)]
pub enum FaceError {
    #[error("{0}")]
    Io(#[from] io::Error),
    #[error("unsupported font format")]
    Unsupported,
    #[error("corrupt font file")]
    Corrupt,
    #[error("font face not found in collection")]
    FaceNotFound,
    #[error("font face is too large")]
    TooLarge,
}

/// 표 하나의 위치. `head` 는 표 이름과 체크섬(다시 묶을 때 그대로 쓴다)
struct Table {
    head: [u8; 8],
    offset: u32,
    length: u32,
}

/// 얼굴 하나의 머리와 표 목록
struct Directory {
    header: [u8; HEADER],
    tables: Vec<Table>,
}

/// `at` 에서 2바이트 큰 끝 정수를 읽는다. 범위를 벗어나면 망가진 파일이다
fn u16_at(bytes: &[u8], at: usize) -> Result<u16, FaceError> {
    let part = bytes.get(at..at + 2).ok_or(FaceError::Corrupt)?;
    Ok(u16::from_be_bytes([part[0], part[1]]))
}

/// `at` 에서 4바이트 큰 끝 정수를 읽는다. 범위를 벗어나면 망가진 파일이다
fn u32_at(bytes: &[u8], at: usize) -> Result<u32, FaceError> {
    let part = bytes.get(at..at + 4).ok_or(FaceError::Corrupt)?;
    Ok(u32::from_be_bytes([part[0], part[1], part[2], part[3]]))
}

/// `offset` 부터 `length` 바이트. 파일 끝을 넘으면 할당하지 않고 거부한다
fn read_at<R: Read + Seek>(
    reader: &mut R,
    file_len: u64,
    offset: u64,
    length: u64,
) -> Result<Vec<u8>, FaceError> {
    let end = offset.checked_add(length).ok_or(FaceError::Corrupt)?;
    if end > file_len {
        return Err(FaceError::Corrupt);
    }
    let size = usize::try_from(length).map_err(|_| FaceError::TooLarge)?;
    let mut bytes = vec![0; size];
    reader.seek(SeekFrom::Start(offset))?;
    reader.read_exact(&mut bytes)?;
    Ok(bytes)
}

/// 얼굴의 머리와 표 목록을 읽는다
fn read_directory<R: Read + Seek>(
    reader: &mut R,
    file_len: u64,
    offset: u64,
) -> Result<Directory, FaceError> {
    let raw = read_at(reader, file_len, offset, HEADER as u64)?;
    let header: [u8; HEADER] = raw.try_into().map_err(|_| FaceError::Corrupt)?;
    if !SFNT.iter().any(|magic| header.starts_with(magic)) {
        return Err(FaceError::Unsupported);
    }
    let count = u16_at(&header, 4)?;
    if count == 0 || count > MAX_TABLES {
        return Err(FaceError::Corrupt);
    }
    let records = read_at(
        reader,
        file_len,
        offset + HEADER as u64,
        u64::from(count) * RECORD as u64,
    )?;
    let mut tables = Vec::with_capacity(usize::from(count));
    for record in records.chunks(RECORD) {
        let mut head = [0; 8];
        head.copy_from_slice(record.get(..8).ok_or(FaceError::Corrupt)?);
        tables.push(Table {
            head,
            offset: u32_at(record, 8)?,
            length: u32_at(record, 12)?,
        });
    }
    Ok(Directory { header, tables })
}

/// 얼굴의 PostScript 이름이 `wanted` 인지 본다. 이름 표가 없거나 읽을 수 없으면 아니다
fn has_postscript_name<R: Read + Seek>(
    reader: &mut R,
    file_len: u64,
    directory: &Directory,
    wanted: &str,
) -> Result<bool, FaceError> {
    let Some(table) = directory
        .tables
        .iter()
        .find(|t| t.head.starts_with(b"name"))
    else {
        return Ok(false);
    };
    if table.length > MAX_NAME_BYTES {
        return Err(FaceError::Corrupt);
    }
    let bytes = read_at(
        reader,
        file_len,
        u64::from(table.offset),
        u64::from(table.length),
    )?;
    let count = usize::from(u16_at(&bytes, 2)?);
    let strings = usize::from(u16_at(&bytes, 4)?);
    for index in 0..count {
        let record = 6 + index * 12;
        if u16_at(&bytes, record + 6)? != POSTSCRIPT_NAME_ID {
            continue;
        }
        let length = usize::from(u16_at(&bytes, record + 8)?);
        let start = strings + usize::from(u16_at(&bytes, record + 10)?);
        let Some(raw) = bytes.get(start..start + length) else {
            continue;
        };
        // PostScript 이름은 ASCII 다. 플랫폼 1(Mac)은 한 바이트, 나머지는 UTF-16BE 로 적는다
        let name: String = if u16_at(&bytes, record)? == 1 {
            raw.iter().map(|b| char::from(*b)).collect()
        } else {
            let units: Vec<u16> = raw
                .chunks(2)
                .filter_map(|c| Some(u16::from_be_bytes([*c.first()?, *c.get(1)?])))
                .collect();
            String::from_utf16_lossy(&units)
        };
        if name == wanted {
            return Ok(true);
        }
    }
    Ok(false)
}

/// 얼굴의 표들을 단일 글꼴 파일로 다시 묶는다. 표 내용은 그대로 두고 위치만 새로 쓴다
fn repack<R: Read + Seek>(
    reader: &mut R,
    file_len: u64,
    directory: &Directory,
    limit: u64,
) -> Result<Vec<u8>, FaceError> {
    let start = HEADER + directory.tables.len() * RECORD;
    // 표마다 4바이트 경계를 맞춘다
    let total = directory.tables.iter().fold(start as u64, |sum, table| {
        sum + u64::from(table.length).next_multiple_of(4)
    });
    if total > limit {
        return Err(FaceError::TooLarge);
    }
    let mut records = directory.header.to_vec();
    let mut body = Vec::new();
    for table in &directory.tables {
        let at = u32::try_from(start + body.len()).map_err(|_| FaceError::TooLarge)?;
        records.extend_from_slice(&table.head);
        records.extend_from_slice(&at.to_be_bytes());
        records.extend_from_slice(&table.length.to_be_bytes());
        body.extend(read_at(
            reader,
            file_len,
            u64::from(table.offset),
            u64::from(table.length),
        )?);
        body.resize(body.len().next_multiple_of(4), 0);
    }
    records.append(&mut body);
    Ok(records)
}

/// 글꼴 파일에서 얼굴 하나를 읽는다. 단일 글꼴은 파일 그대로, 묶음은 PostScript 이름이 `postscript` 인 얼굴만 다시 묶어
/// 돌려준다. 결과가 `limit` 을 넘으면 거부한다
pub fn read_face<R: Read + Seek>(
    reader: &mut R,
    postscript: &str,
    limit: u64,
) -> Result<Vec<u8>, FaceError> {
    let file_len = reader.seek(SeekFrom::End(0))?;
    let magic = read_at(reader, file_len, 0, 4)?;
    if magic != TTC {
        // 머리를 읽어 지원하는 형식인지 확인한다 (dfont·Type 1 등은 거부)
        read_directory(reader, file_len, 0)?;
        if file_len > limit {
            return Err(FaceError::TooLarge);
        }
        return read_at(reader, file_len, 0, file_len);
    }
    let count = u32_at(&read_at(reader, file_len, 8, 4)?, 0)?;
    if count == 0 || count > MAX_FACES {
        return Err(FaceError::Corrupt);
    }
    let offsets = read_at(reader, file_len, HEADER as u64, u64::from(count) * 4)?;
    for index in 0..count as usize {
        let directory = read_directory(reader, file_len, u64::from(u32_at(&offsets, index * 4)?))?;
        if has_postscript_name(reader, file_len, &directory, postscript)? {
            return repack(reader, file_len, &directory, limit);
        }
    }
    Err(FaceError::FaceNotFound)
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    use std::io::Cursor;

    /// name 표 하나 (PostScript 이름 한 개, UTF-16BE)
    fn name_table(name: &str) -> Vec<u8> {
        let text: Vec<u8> = name.encode_utf16().flat_map(u16::to_be_bytes).collect();
        let mut out = Vec::new();
        for v in [
            0,
            1,
            18,
            3,
            1,
            0x409,
            POSTSCRIPT_NAME_ID,
            text.len() as u16,
            0,
        ] {
            out.extend_from_slice(&v.to_be_bytes());
        }
        out.extend(text);
        out
    }

    /// 얼굴마다 (PostScript 이름, glyf 내용)을 담은 묶음을 만든다
    fn collection(faces: &[(&str, &[u8])]) -> Vec<u8> {
        let directory = HEADER + 2 * RECORD;
        let first = HEADER + faces.len() * 4;
        let mut data_at = first + faces.len() * directory;
        let mut out = TTC.to_vec();
        out.extend_from_slice(&0x0001_0000u32.to_be_bytes());
        out.extend_from_slice(&(faces.len() as u32).to_be_bytes());
        for i in 0..faces.len() {
            out.extend_from_slice(&((first + i * directory) as u32).to_be_bytes());
        }
        let mut data = Vec::new();
        for (name, glyf) in faces {
            out.extend_from_slice(&SFNT[0]);
            out.extend_from_slice(&2u16.to_be_bytes());
            out.extend_from_slice(&[0; 6]);
            for (tag, table) in [(b"glyf", glyf.to_vec()), (b"name", name_table(name))] {
                out.extend_from_slice(tag);
                out.extend_from_slice(&7u32.to_be_bytes());
                out.extend_from_slice(&(data_at as u32).to_be_bytes());
                out.extend_from_slice(&(table.len() as u32).to_be_bytes());
                data_at += table.len();
                data.extend(table);
            }
        }
        out.extend(data);
        out
    }

    /// 다시 묶은 단일 글꼴에서 표 하나의 내용
    fn table(face: &[u8], tag: &[u8; 4]) -> Vec<u8> {
        let mut reader = Cursor::new(face.to_vec());
        let directory = read_directory(&mut reader, face.len() as u64, 0).unwrap();
        let found = directory
            .tables
            .iter()
            .find(|t| t.head.starts_with(tag))
            .unwrap();
        assert_eq!(found.offset % 4, 0, "표는 4바이트 경계에 놓인다");
        face[found.offset as usize..][..found.length as usize].to_vec()
    }

    #[test]
    fn collection_returns_the_named_face_only() {
        let bytes = collection(&[("Mono-Regular", b"regular!!"), ("Mono-Bold", b"bold!")]);
        let face = read_face(&mut Cursor::new(bytes), "Mono-Bold", MAX_FACE_BYTES).unwrap();
        assert_eq!(&face[..4], &SFNT[0], "묶음이 아니라 단일 글꼴이다");
        assert_eq!(table(&face, b"glyf"), b"bold!");
        assert_eq!(table(&face, b"name"), name_table("Mono-Bold"));
        // 다시 묶은 결과를 단일 글꼴로 다시 읽어도 같다
        let again = read_face(&mut Cursor::new(face.clone()), "무시", MAX_FACE_BYTES).unwrap();
        assert_eq!(again, face);
    }

    #[test]
    fn unknown_face_and_format_are_rejected() {
        let bytes = collection(&[("Mono-Regular", b"regular")]);
        assert!(matches!(
            read_face(&mut Cursor::new(bytes), "Mono-Italic", MAX_FACE_BYTES),
            Err(FaceError::FaceNotFound)
        ));
        for other in [&b"wOF2aaaaaaaaaaaa"[..], b"%!PS-AdobeFont-1.0"] {
            assert!(matches!(
                read_face(&mut Cursor::new(other.to_vec()), "x", MAX_FACE_BYTES),
                Err(FaceError::Unsupported)
            ));
        }
    }

    #[test]
    fn size_limit_applies_to_single_and_collection() {
        let bytes = collection(&[("Mono-Regular", &[1; 400])]);
        let face = read_face(
            &mut Cursor::new(bytes.clone()),
            "Mono-Regular",
            MAX_FACE_BYTES,
        )
        .unwrap();
        for source in [bytes, face] {
            assert!(matches!(
                read_face(&mut Cursor::new(source), "Mono-Regular", 100),
                Err(FaceError::TooLarge)
            ));
        }
    }

    #[test]
    fn truncated_or_altered_files_never_panic() {
        let bytes = collection(&[("Mono-Regular", b"regular!!"), ("Mono-Bold", b"bold!")]);
        for end in 0..bytes.len() {
            assert!(
                read_face(
                    &mut Cursor::new(bytes[..end].to_vec()),
                    "Mono-Bold",
                    MAX_FACE_BYTES
                )
                .is_err(),
                "{end}바이트에서 잘린 파일"
            );
        }
        // 한 바이트씩 최댓값으로 바꿔도(표 수·위치·길이 조작) 패닉하거나 큰 할당을 하지 않는다
        for at in 0..bytes.len() {
            let mut altered = bytes.clone();
            altered[at] = 0xff;
            let _ = read_face(&mut Cursor::new(altered), "Mono-Bold", MAX_FACE_BYTES);
        }
    }
}
