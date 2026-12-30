import type { IpcClient, LargeIndexProgress, LargeLine } from '@mgit/ipc';

/** 한 번에 받아 함께 보관하는 줄 수 */
export const BLOCK_LINES = 200;
/** 보관하는 묶음 수. 넘으면 오래 쓰지 않은 것부터 버려 메모리가 파일 크기에 비례하지 않는다 */
export const MAX_BLOCKS = 12;
/** 동시에 보내는 줄 조회 수. 스크롤바를 끌 때 지나친 자리의 요청이 쌓이지 않게 한다 */
const MAX_REQUESTS = 2;

/** 받은 줄 묶음 */
interface Block {
  /** 받을 때의 열기 차례. 지금과 다르면 다시 받을 때까지만 보인다 */
  generation: number;
  /** 이 차례에 확인한 줄 수. 색인이 끝나기 전에 적게 왔으면 온 만큼이고, 더 받을 수 있게 되면 다시 받는다 */
  known: number;
  lines: readonly LargeLine[];
}

/**
 * 연 큰 파일의 색인 진행과 줄 묶음 캐시 (화면과 떨어진 저장소). 여닫는 일은 `useLargeFile` 이 하고, 화면은 구독해 다시 그린다.
 * 파일이 바뀌어 다시 열면(`attach`) 앞의 줄 수와 줄을 새것이 올 때까지 두어, 자라는 로그가 깜빡이거나 맨 위로 튀지 않는다
 */
export class LargeSource {
  /** 화면에 보일 줄 수. 색인이 앞의 줄 수를 넘거나 끝날 때까지는 앞의 줄 수다 */
  lines: number;
  maxLineBytes = 0;
  /** 읽은 비율 (0~1) */
  ratio = 0;
  /** 색인이 끝났는지 */
  done = false;
  /** 지금 연 핸들. 여는 중이거나 닫혔으면 null */
  handle: number | null = null;
  /** 열 때마다 오르는 차례 (찾기를 다시 돌릴 신호) */
  generation = 0;
  /** 찾기가 도는 중인지. 그동안에는 바뀐 파일을 다시 열지 않는다 (계속 자라는 로그에서도 찾기가 끝나게) */
  finding = false;

  private version = 0;
  private size = 0;
  /** 이번 색인이 센 줄 수 */
  private indexed = 0;
  private readonly listeners = new Set<() => void>();
  /** 오래 쓰지 않은 차례 */
  private readonly blocks = new Map<number, Block>();
  private readonly inflight = new Set<number>();
  /** 실패했거나 적게 온 묶음. 색인이 진행되거나 화면이 움직일 때까지 다시 묻지 않는다 */
  private readonly failed = new Set<number>();
  private wanted: [first: number, last: number] | null = null;

  private readonly client: IpcClient;
  private readonly onClosed: () => void;

  /**
   * `onClosed` 는 핸들이 닫혀 있었을 때 부른다 (다시 열어야 한다). `lines` 는 색인 전에 보일 줄 수다 (보던 자리로 곧바로
   * 돌아가게)
   */
  constructor(client: IpcClient, onClosed: () => void, lines = 0) {
    this.client = client;
    this.onClosed = onClosed;
    this.lines = lines;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  /** 바뀔 때마다 달라지는 값 */
  snapshot = (): number => this.version;

  private emit(): void {
    this.version += 1;
    for (const listener of this.listeners) listener();
  }

  /** 새로 연 핸들을 쓴다. `keep` 이 거짓이면(다른 인코딩) 앞의 줄을 버린다 */
  attach(handle: number, size: number, keep: boolean): void {
    this.handle = handle;
    this.size = size;
    this.generation += 1;
    this.indexed = 0;
    this.ratio = 0;
    this.done = false;
    this.inflight.clear();
    this.failed.clear();
    if (!keep) this.blocks.clear();
    this.emit();
  }

  /** 핸들을 놓는다. 받아 둔 줄은 다시 열 때까지 그대로 보인다 */
  detach(): void {
    this.handle = null;
    this.done = false;
    this.ratio = 0;
    this.emit();
  }

  /** 색인 진행을 받는다 */
  progress({ lines, bytes, maxLineBytes, done }: LargeIndexProgress): void {
    this.indexed = lines;
    this.lines = done ? lines : Math.max(this.lines, lines);
    this.maxLineBytes = done ? maxLineBytes : Math.max(this.maxLineBytes, maxLineBytes);
    this.ratio = done || this.size === 0 ? 1 : Math.min(1, bytes / this.size);
    this.done = done;
    this.failed.clear();
    this.pump();
    this.emit();
  }

  /** 받아 둔 줄. 아직 없으면 undefined */
  line(index: number): LargeLine | undefined {
    return this.blocks.get(Math.floor(index / BLOCK_LINES))?.lines[index % BLOCK_LINES];
  }

  /** 화면이 보이려는 줄 범위 (양 끝 포함)를 알린다. 없는 묶음과 그 앞뒤 묶음을 받아 온다 */
  want(first: number, last: number): void {
    if (last < first) return;
    if (this.wanted?.[0] !== first || this.wanted[1] !== last) {
      this.wanted = [first, last];
      this.failed.clear();
    }
    this.pump();
  }

  /** 필요한 묶음의 차례: 보이는 것 먼저, 그다음 앞뒤 하나씩 */
  private wantedBlocks(): number[] {
    if (!this.wanted) return [];
    const first = Math.floor(this.wanted[0] / BLOCK_LINES);
    const last = Math.floor(this.wanted[1] / BLOCK_LINES);
    const blocks = Array.from({ length: last - first + 1 }, (_, i) => first + i);
    return [...blocks, last + 1, first - 1];
  }

  /**
   * 그 묶음을 (다시) 받아야 하는지. 일부만 받은 묶음은 빠진 줄이 화면에 필요하거나 색인이 끝났을 때만 다시 받는다 — 색인이
   * 한 걸음 갈 때마다 받으면 아주 긴 줄이 든 묶음을 여러 번 읽는다
   */
  private needs(block: number, count: number): boolean {
    const held = this.blocks.get(block);
    if (held?.generation !== this.generation) return true;
    if (held.known >= count) return false;
    return this.done || (this.wanted?.[1] ?? -1) >= block * BLOCK_LINES + held.known;
  }

  /** 지금 받을 수 있는 그 묶음의 줄 수 */
  private available(block: number): number {
    return Math.min(BLOCK_LINES, this.indexed - block * BLOCK_LINES);
  }

  /** 자리가 남는 만큼 필요한 묶음을 요청한다 */
  private pump(): void {
    const { handle, generation, done } = this;
    if (handle === null) return;
    const wanted = this.wantedBlocks();
    // 쓰는 묶음을 맨 뒤로 옮겨 오래 쓰지 않은 것부터 버려지게 한다
    for (const block of wanted.toReversed()) {
      const held = this.blocks.get(block);
      if (!held) continue;
      this.blocks.delete(block);
      this.blocks.set(block, held);
    }
    for (const block of wanted) {
      if (this.inflight.size >= MAX_REQUESTS) return;
      const count = this.available(block);
      if (block < 0 || count <= 0 || this.inflight.has(block) || this.failed.has(block)) continue;
      if (!this.needs(block, count)) continue;
      this.inflight.add(block);
      void this.client.fsLargeLines(handle, block * BLOCK_LINES, count).then(
        (result) => {
          if (this.handle !== handle) return;
          this.inflight.delete(block);
          if (result.kind === 'closed') {
            this.handle = null;
            this.onClosed();
            return;
          }
          // 앞서 받은 묶음이 더 길면(다시 색인하는 중) 다 셀 때까지 그대로 둔다
          const old = this.blocks.get(block);
          const lines =
            old && !this.done && old.lines.length > result.lines.length
              ? [...result.lines, ...old.lines.slice(result.lines.length)]
              : result.lines;
          this.blocks.delete(block);
          // 줄바꿈 없는 마지막 줄은 색인이 끝나야 온다. 끝난 뒤에 물은 것만 적게 와도 다 받은 것으로 본다
          const short = result.lines.length < count;
          this.blocks.set(block, {
            generation,
            known: short && !done ? result.lines.length : count,
            lines,
          });
          // 아직 색인하는 중이면 다음 진행까지 다시 묻지 않는다
          if (short && !this.done) this.failed.add(block);
          for (const oldest of this.blocks.keys()) {
            if (this.blocks.size <= MAX_BLOCKS) break;
            this.blocks.delete(oldest);
          }
          this.pump();
          this.emit();
        },
        () => {
          if (this.handle !== handle) return;
          // 다음에 화면이 움직이거나 색인이 진행될 때 다시 해 본다
          this.inflight.delete(block);
          this.failed.add(block);
          this.pump();
        },
      );
    }
  }

  /** 핸들이 닫혀 있었다고 알린다 (찾기가 알아챘을 때) */
  closed(handle: number): void {
    if (this.handle !== handle) return;
    this.handle = null;
    this.onClosed();
  }
}
