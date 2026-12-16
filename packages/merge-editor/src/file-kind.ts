/** 확장자보다 환경 파일 이름을 우선한다. */
export function isDotenvPath(path: string): boolean {
  return /^(?:\.env(?:\..+)?|.+\.env)$/i.test(path.split(/[\\/]/).pop() ?? '');
}
