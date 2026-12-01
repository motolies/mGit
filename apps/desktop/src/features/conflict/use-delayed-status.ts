import { useCallback, useEffect, useRef, useState } from 'react';

/** 알리기까지 기다리는 시간 (ms). 이어서 바뀌는 동안에는 마지막 것만 읽는다 */
const ANNOUNCE_DELAY_MS = 300;

/** 알림 글자 하나와 그것을 정하는 동작: 잠깐 뒤 마지막 것만 알린다. 빈 글자면 기다리던 것까지 바로 지운다 */
export function useDelayedStatus(): [string, (text: string) => void] {
  const [status, setStatus] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const announce = useCallback((text: string) => {
    clearTimeout(timer.current);
    if (text === '') setStatus('');
    else timer.current = setTimeout(() => setStatus(text), ANNOUNCE_DELAY_MS);
  }, []);
  return [status, announce];
}
