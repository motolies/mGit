/**
 * 전체 화면에서 Esc 를 눌러도 창으로 돌아가지 않게 한다. 화면이 처리하지 않은 Esc 를 WebKit 이 OS 의 취소 명령
 * (`cancelOperation:`)으로 응답자 체인에 올리면 macOS 가 전체 화면을 푼다. WebKit 은 이 명령을 `keypress` 때 올리므로 그 기본
 * 동작만 막는다. `keydown` 에서 막으면 대화상자(`<dialog>`)가 Esc 로 닫히지 않고, 막힌 키를 건너뛰는 화면의 Esc 처리기도
 * 멈춘다. 안쪽에서 전파를 멈춰도 받도록 내려오는 길에서 듣는다. 해제 함수를 준다. 웹뷰에 온 키만 막으므로, 전체 화면에서 나온 뒤
 * 키 입력을 웹뷰로 되돌리는 것은 Rust 의 `fullscreen_focus` 가 한다
 */
export function installFullscreenEscapeGuard(target: Window = window): () => void {
  const guard = (event: KeyboardEvent) => {
    if (event.key === 'Escape') event.preventDefault();
  };
  target.addEventListener('keypress', guard, true);
  return () => target.removeEventListener('keypress', guard, true);
}
