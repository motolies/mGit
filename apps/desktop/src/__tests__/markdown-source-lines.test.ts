import { describe, expect, it } from 'vitest';
import { scrollMap } from '../features/workspace/markdown/scroll-map';
import { previewLineTop, sourceLineAt } from '../features/workspace/markdown/source-lines';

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

describe('sourceLineAt', () => {
  /** HTML 조각의 첫 요소 */
  function element(html: string): HTMLElement {
    const root = document.createElement('div');
    root.innerHTML = html;
    return root.firstElementChild as HTMLElement;
  }
  /** 요소 안에서 그 글자가 처음 나오는 자리 */
  function caretAt(root: HTMLElement, text: string) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const offset = (node.textContent ?? '').indexOf(text);
      if (offset !== -1) return { node, offset };
    }
    throw new Error(`missing ${text}`);
  }

  it('한 줄 요소와 글자 위치를 모를 때는 시작 줄이다', () => {
    const heading = element('<h2 data-line="7" data-end-line="7">제목</h2>');
    expect(sourceLineAt(heading, caretAt(heading, '목'))).toBe(7);
    const paragraph = element('<p data-line="3" data-end-line="5">첫 줄\n둘째 줄\n셋째 줄</p>');
    expect(sourceLineAt(paragraph, null)).toBe(3);
  });
  it('여러 줄 문단은 누른 글자까지의 줄바꿈 수를 더한다', () => {
    const paragraph = element(
      '<p data-line="3" data-end-line="5">첫 줄\n둘째 <strong>굵은</strong> 줄\n셋째 줄</p>',
    );
    expect(sourceLineAt(paragraph, caretAt(paragraph, '첫'))).toBe(3);
    expect(sourceLineAt(paragraph, caretAt(paragraph, '둘째'))).toBe(4);
    // 줄 정보가 없는 인라인 안을 눌러도 문단의 글이다
    expect(sourceLineAt(paragraph, caretAt(paragraph, '굵은'))).toBe(4);
    expect(sourceLineAt(paragraph, caretAt(paragraph, '셋째'))).toBe(5);
  });
  it('펜스 코드 블록은 펜스 줄을 건너뛰고, 토큰으로 나뉜 줄도 같다', () => {
    const plain = element('<pre data-line="10" data-end-line="14"><code>a1\nb2\nc3</code></pre>');
    expect(sourceLineAt(plain, caretAt(plain, 'a1'))).toBe(11);
    expect(sourceLineAt(plain, caretAt(plain, 'b2'))).toBe(12);
    expect(sourceLineAt(plain, caretAt(plain, 'c3'))).toBe(13);
    const tokens = element(
      '<pre data-line="10" data-end-line="14"><code>' +
        '<span><span>a1</span></span><span>\n<span>b2</span></span><span>\n<span>c3</span></span>' +
        '</code></pre>',
    );
    expect(sourceLineAt(tokens, caretAt(tokens, 'c3'))).toBe(13);
  });
  it('닫는 펜스가 없는 코드 블록도 펜스 줄을 건너뛴다', () => {
    const open = element('<pre data-line="10" data-end-line="12"><code>a1\nb2</code></pre>');
    expect(sourceLineAt(open, caretAt(open, 'b2'))).toBe(12);
  });
  it('들여쓴 코드 블록은 시작 줄이 첫 내용 줄이다', () => {
    const indented = element('<pre data-line="4" data-end-line="6"><code>a1\nb2\nc3</code></pre>');
    expect(sourceLineAt(indented, caretAt(indented, 'a1'))).toBe(4);
    expect(sourceLineAt(indented, caretAt(indented, 'c3'))).toBe(6);
  });
  it('다른 블록을 담는 요소와, 더 안쪽 요소의 글은 시작 줄이다', () => {
    const list = element(
      '<ul data-line="1" data-end-line="4">\n' +
        '<li data-line="1" data-end-line="2">가\n나</li>\n' +
        '<li data-line="3" data-end-line="4">다\n라</li>\n</ul>',
    );
    // 목록 여백을 눌러 글자 위치가 둘째 항목에 잡혀도 목록의 시작 줄이다
    expect(sourceLineAt(list, caretAt(list, '라'))).toBe(1);
    const item = list.querySelectorAll<HTMLElement>('li')[1] as HTMLElement;
    expect(sourceLineAt(item, caretAt(item, '라'))).toBe(4);
    const diagram = element(
      '<div data-line="20" data-end-line="24"><details open><pre><code>graph\nA</code></pre></details></div>',
    );
    expect(sourceLineAt(diagram, caretAt(diagram, 'A'))).toBe(20);
  });
  it('요소의 줄 범위를 넘지 않고, 줄 정보가 없으면 null 이다', () => {
    const paragraph = element('<p data-line="3" data-end-line="4">가\n나\n다</p>');
    expect(sourceLineAt(paragraph, caretAt(paragraph, '다'))).toBe(4);
    expect(sourceLineAt(element('<p>글</p>'), null)).toBeNull();
    // 요소 밖의 글자 위치는 쓰지 않는다
    const other = element('<p data-line="9" data-end-line="9">밖\n글</p>');
    expect(sourceLineAt(paragraph, caretAt(other, '글'))).toBe(3);
  });
});

describe('분할 스크롤 위치', () => {
  it('큰 다이어그램의 줄 내부 진행률을 유지하고 다음 문단으로 이어진다', () => {
    const map = scrollMap([
      { start: 3, end: 22, top: 60, height: 3000 },
      { start: 24, end: 24, top: 3080, height: 20 },
    ]);
    for (const line of [3, 3.5, 8, 13, 18, 22.75, 23, 24]) {
      expect(map.lineAt(map.topAt(line))).toBeCloseTo(line);
    }
    expect(map.topAt(13)).toBe(1560);
    expect(map.visible(4, 1500, 2100)).toBe(true);
    expect(map.visible(24, 1500, 2100)).toBe(false);
  });
  it('블록 밖의 빈 줄은 앞뒤 블록 사이의 자리가 화면에 있으면 보이는 줄이다', () => {
    const map = scrollMap([
      { start: 1, end: 1, top: 0, height: 40 },
      { start: 3, end: 3, top: 60, height: 40 },
    ]);
    // 블록 사이의 빈 줄과 마지막 블록 뒤의 빈 줄
    expect(map.visible(2, 0, 500)).toBe(true);
    expect(map.visible(4, 0, 500)).toBe(true);
    expect(map.visible(5, 0, 500)).toBe(true);
    expect(map.visible(2, 200, 700)).toBe(false);
    expect(map.visible(5, 200, 700)).toBe(false);
  });
  it('한 줄 그림 안에서도 양방향으로 움직인다', () => {
    const map = scrollMap([{ start: 1, end: 1, top: 0, height: 2000 }]);
    expect(map.lineAt(500)).toBe(1.25);
    expect(map.topAt(1.75)).toBe(1500);
  });
});
