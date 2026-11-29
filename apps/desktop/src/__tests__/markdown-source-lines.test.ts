import { describe, expect, it } from 'vitest';
import { previewLineTop } from '../features/workspace/markdown/source-lines';

describe('previewLineTop', () => {
  // 제목(1줄), 문단(3~6줄), 목록(8~12줄: 항목 8~9, 항목 11~12)
  const marks = [
    { start: 1, end: 1, top: 0, height: 40 },
    { start: 3, end: 6, top: 60, height: 80 },
    { start: 8, end: 12, top: 160, height: 100 },
    { start: 8, end: 9, top: 160, height: 40 },
    { start: 11, end: 12, top: 220, height: 40 },
  ];
  it('블록의 첫 줄은 블록 위다', () => {
    expect(previewLineTop(marks, 1)).toBe(0);
    expect(previewLineTop(marks, 3)).toBe(60);
    expect(previewLineTop(marks, 11)).toBe(220);
  });
  it('여러 줄 블록 안은 줄 비율로 잇는다', () => {
    expect(previewLineTop(marks, 5)).toBe(100);
    expect(previewLineTop(marks, 12)).toBe(240);
  });
  it('빈 줄은 앞 블록의 끝이다', () => {
    expect(previewLineTop(marks, 2)).toBe(40);
    expect(previewLineTop(marks, 7)).toBe(140);
    // 목록이 품은 빈 줄도 앞 항목의 끝이다
    expect(previewLineTop(marks, 10)).toBe(200);
  });
  it('문서 밖의 줄은 처음과 끝에 맞춘다', () => {
    expect(previewLineTop([{ start: 4, end: 4, top: 10, height: 20 }], 1)).toBe(10);
    expect(previewLineTop(marks, 99)).toBe(260);
    expect(previewLineTop([], 1)).toBeNull();
  });
  it('문단 안 강조 뒤의 줄은 강조에 묶이지 않고 문단 끝까지 잇는다', () => {
    const paragraph = [
      { start: 1, end: 10, top: 0, height: 200 },
      { start: 2, end: 2, top: 20, height: 20 },
    ];
    expect(previewLineTop(paragraph, 2)).toBe(20);
    expect(previewLineTop(paragraph, 7)).toBe(120);
  });
});
