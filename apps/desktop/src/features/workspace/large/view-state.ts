/** 화면을 떠난 뷰어가 보던 자리: 맨 윗줄(0부터, 줄 중간이면 소수)과 그때의 줄 수 */
export interface LargeViewState {
  line: number;
  lines: number;
}

const views = new Map<string, LargeViewState>();

/** 화면을 떠난 파일의 자리. 실행 중에만 보관한다 */
export function largeViewState(key: string): LargeViewState | undefined {
  return views.get(key);
}

/** 화면을 떠날 때의 자리를 적어 둔다 */
export function saveLargeViewState(key: string, state: LargeViewState): void {
  views.set(key, state);
}
