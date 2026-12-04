import { Button, S, ToolGroup } from '@mgit/ui';
import { type CSSProperties, type RefObject, useEffect } from 'react';
import { commandTarget, registerCommand } from '../command-registry';
import { useCodeFont } from '../store/code-font';
import { changeEditorZoom, useEditorPreferences } from '../store/editor-preferences';
import { useCommandTitle } from './use-command-shortcut';

/** 설정 12·배율 100% 일 때의 글자 크기와 줄 높이 (px). 다른 크기의 줄 높이와 미리보기 배율은 이 비율로 정한다 */
const BASE_FONT_SIZE = 12;
const BASE_LINE_HEIGHT = 20;

/**
 * 본문의 글자 크기와 거기서 정해지는 값: 글자 크기는 설정의 편집기 글자 크기 × 배율이다. 줄 높이는 정수 px 로 맞춰 줄을
 * 직접 놓는 화면(읽기 전용 보기·줄별 이력)에서 줄 사이가 벌어지지 않게 한다. `scalePercent` 는 12px 를 100 으로 본 배율로,
 * 글자 크기가 아닌 배율로 커지는 Markdown 미리보기가 쓴다. `fontKey` 는 코드 글꼴이 바뀔 때마다 달라진다.
 */
export function useEditorMetrics() {
  const { zoomPercent, fontSize: base } = useEditorPreferences();
  const { revision: fontKey } = useCodeFont();
  const fontSize = (base * zoomPercent) / 100;
  return {
    zoomPercent,
    fontSize,
    lineHeight: Math.round((fontSize * BASE_LINE_HEIGHT) / BASE_FONT_SIZE),
    scalePercent: (fontSize / BASE_FONT_SIZE) * 100,
    fontKey,
  };
}

/** 활성 본문에만 배율 명령을 연결하고 일반 입력란의 키는 보호한다. 돌려주는 값은 `useEditorMetrics` 와 같다. */
export function useEditorZoom(ref: RefObject<HTMLElement | null>) {
  const metrics = useEditorMetrics();
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const cleanups = (['zoomOut', 'zoomReset', 'zoomIn'] as const).map((name, index) =>
      registerCommand(`editor.${name}`, element, {
        enabled: () => !commandTarget()?.closest('input, textarea, select'),
        run: () => changeEditorZoom((index - 1) as -1 | 0 | 1),
      }),
    );
    return () =>
      cleanups.forEach((cleanup) => {
        cleanup();
      });
  });
  return metrics;
}

/** 배율 % 단추: 숫자 폭을 고정해 배율이 바뀌어도 옆 묶음이 밀리지 않는다 */
const PERCENT_STYLE: CSSProperties = {
  fontVariantNumeric: 'tabular-nums',
  minWidth: '6ch',
  justifyContent: 'center',
};

/** 배율 버튼은 현재 본문 포커스를 보존하며 키보드로도 조작할 수 있다. 세 단추를 붙인 세그먼트 하나로 보인다 */
export function EditorZoomControls() {
  const { zoomPercent } = useEditorPreferences();
  const out = useCommandTitle('editor.zoomOut', S.fileEditor.zoomOut);
  const into = useCommandTitle('editor.zoomIn', S.fileEditor.zoomIn);
  return (
    <ToolGroup segmented label={S.fileEditor.zoom}>
      <Button
        size="compact"
        title={out}
        aria-label={out}
        disabled={zoomPercent <= 50}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => changeEditorZoom(-1)}
      >
        −
      </Button>
      <Button
        size="compact"
        title={S.fileEditor.zoomReset}
        aria-label={`${S.fileEditor.zoomReset} (${zoomPercent}%)`}
        style={PERCENT_STYLE}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => changeEditorZoom(0)}
      >
        {zoomPercent}%
      </Button>
      <Button
        size="compact"
        title={into}
        aria-label={into}
        disabled={zoomPercent >= 200}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => changeEditorZoom(1)}
      >
        +
      </Button>
    </ToolGroup>
  );
}
