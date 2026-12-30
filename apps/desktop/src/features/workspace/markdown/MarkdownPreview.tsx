import { languagePath, parserFor, type Span, tokenize } from '@mgit/diff-view';
import type { FsImage, IpcClient, SessionId } from '@mgit/ipc';
import { isHTMLElement, S } from '@mgit/ui';
import {
  Children,
  type ComponentProps,
  type CSSProperties,
  createContext,
  isValidElement,
  type MouseEvent,
  type ReactNode,
  type Ref,
  type SyntheticEvent,
  useCallback,
  useContext,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import ReactMarkdown, {
  type Components,
  defaultUrlTransform,
  type ExtraProps,
} from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ContextMenuArea, type MenuItem, menuGroups } from '../../../components/ContextMenu';
import { selectionCopyItems } from '../../../components/TextContextMenu';
import { FocusTier, onFocusRefresh } from '../../../store/focus-refresh';
import { DiffFindBar } from '../../diff/DiffFindBar';
import { canHighlight, countLines } from '../FileView';
import { CopyCode } from './CopyCode';
import { remarkLocalLinks } from './local-links';
import styles from './MarkdownPreview.module.css';
import { MermaidBlock } from './MermaidBlock';
import type { MermaidTheme } from './mermaid-renderer';
import { localFilePath, type MarkdownViewState } from './preview-state';
import {
  type CaretPlace,
  type LineAttributes,
  lineAttributes,
  previewLineTop,
  rehypeSourceLines,
  sourceLineAt,
} from './source-lines';
import { type PreviewScroll, usePreviewFind } from './use-preview-find';

export interface PreviewSource {
  client: IpcClient;
  session: SessionId;
  path: string;
}
/** 편집기가 미리보기에 시키는 일회성 동작 */
export interface PreviewControls {
  /** 원문 줄(1부터)이 세로 가운데에 오게 한 번 스크롤한다 */
  revealLine(line: number): void;
  scrollArea(): { host: HTMLElement; body: HTMLElement; release(): void } | null;
  /** 미리보기 안의 찾기 줄을 열고 칸에 포커스를 준다 (큰 문서라 본문을 생략했으면 아무 일도 하지 않는다) */
  openFind(): void;
}
/** 미리보기 우클릭 메뉴의 재료: 우클릭한 순간의 선택을 복사하는 항목과, 편집기로 옮길 원문 줄 */
interface PreviewMenuTarget {
  copy: MenuItem[];
  line: number | null;
}
type ImageCache = Map<string, Promise<FsImage>>;

/**
 * 미리보기에 보이는 로컬 그림의 읽기 캐시와 파일 표지·판. 2초 검사 신호에는 표지만 묻고(N6 의 `fsFileStamps`), 표지가
 * 바뀐 그림만 캐시를 비우고 판을 올려 그 그림만 다시 읽는다 — 본문(Markdown·Mermaid)은 다시 그리지 않는다
 */
interface ImageWatch {
  cache: ImageCache;
  /** 지금 보이는 로컬 그림 경로와 그 경로를 쓰는 그림 수 */
  shown: Map<string, number>;
  /** 경로마다 읽기 직전에 본 표지 (일반 파일이 아니거나 모르면 null — 그런 그림은 검사마다 다시 읽는다) */
  stamps: Map<string, string | null>;
  /** 경로마다 다시 읽은 횟수 (그림이 다시 읽을 때를 안다) */
  versions: Map<string, number>;
  listeners: Set<() => void>;
}

/** 빈 그림 감시를 만든다 (원본·새로고침·포커스가 바뀌면 새로 만들어 모든 그림을 다시 읽는다) */
function createImageWatch(): ImageWatch {
  return {
    cache: new Map(),
    shown: new Map(),
    stamps: new Map(),
    versions: new Map(),
    listeners: new Set(),
  };
}

/** 표지를 먼저 적고 그림을 읽는다. 표지 뒤에 바뀐 그림은 다음 검사에서 표지가 달라 한 번 더 읽힌다 */
function readImage(watch: ImageWatch, source: PreviewSource, path: string): Promise<FsImage> {
  return source.client
    .fsFileStamps(source.session, [path])
    .then(
      ([stamp]) => stamp ?? null,
      () => null,
    )
    .then((stamp) => {
      watch.stamps.set(path, stamp);
      return source.client.fsReadImage(source.session, path);
    })
    .catch((): FsImage => ({ kind: 'denied' }));
}

/**
 * 보이는 로컬 그림의 표지를 한 번에 묻고 바뀐 그림만 다시 읽게 한다. 아직 읽는 중인 그림(표지를 적기 전)은 건너뛴다.
 * 표지를 모르면(null·조회 실패) 예전처럼 다시 읽는다
 */
async function checkImages(watch: ImageWatch, source: PreviewSource): Promise<void> {
  const paths = [...watch.shown.keys()].filter((path) => watch.stamps.has(path));
  if (paths.length === 0) {
    return;
  }
  const stamps = await source.client
    .fsFileStamps(source.session, paths)
    .catch(() => paths.map(() => null));
  const changed = paths.filter((path, i) => {
    const before = watch.stamps.get(path);
    const stamp = stamps[i] ?? null;
    return stamp === null || stamp !== before;
  });
  if (changed.length === 0) {
    return;
  }
  for (const path of changed) {
    watch.cache.delete(path);
    watch.stamps.delete(path);
    watch.versions.set(path, (watch.versions.get(path) ?? 0) + 1);
  }
  for (const listener of watch.listeners) {
    listener();
  }
}

/** 코드 블록도 소스 편집기와 동일한 파서·토큰을 사용한다. */
function CodeBlock({
  source,
  language,
  lines,
}: {
  source: string;
  language: string;
  lines: LineAttributes;
}) {
  const [result, setResult] = useState<{
    source: string;
    language: string;
    spans: Span[][];
  } | null>(null);
  useEffect(() => {
    let live = true;
    const path = languagePath(language);
    if (path)
      void parserFor(path, [source]).then((parser) => {
        if (live && parser) setResult({ source, language, spans: tokenize(parser, source) });
      });
    return () => {
      live = false;
    };
  }, [source, language]);
  const spans = result?.source === source && result.language === language ? result.spans : null;
  return (
    <div className={styles.codeBlock}>
      <pre {...lines}>
        <code>
          {spans
            ? spans.map((line, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: 파싱 결과의 줄과 조각은 위치로 식별한다.
                <span key={index}>
                  {index ? '\n' : ''}
                  {line.map((span, i) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: 같은 줄의 토큰 위치다.
                    <span key={i} className={span.cls || undefined}>
                      {span.text}
                    </span>
                  ))}
                </span>
              ))
            : source}
        </code>
      </pre>
      {source && <CopyCode key={source} source={source} />}
    </div>
  );
}

/**
 * 로컬 요청을 공유하며 브라우저 이미지 실패에도 대체 텍스트와 이유를 표시한다. 보이는 동안 경로를 그림 감시에 올려 두고,
 * 감시가 그 경로의 판을 올리면(파일 표지가 바뀜) 그 그림만 다시 읽는다
 */
function PreviewImage({
  src,
  alt,
  title,
  source,
  watch,
}: {
  src: string;
  alt: string;
  title?: string;
  source: PreviewSource;
  watch: ImageWatch;
}) {
  const remote = /^https?:\/\//i.test(src);
  const path = remote ? null : localFilePath(source.path, src);
  const [result, setResult] = useState<FsImage | null>(null);
  const [failed, setFailed] = useState(false);
  const subscribe = useCallback(
    (listener: () => void) => {
      watch.listeners.add(listener);
      return () => {
        watch.listeners.delete(listener);
      };
    },
    [watch],
  );
  const version = useSyncExternalStore(subscribe, () =>
    path === null ? 0 : (watch.versions.get(path) ?? 0),
  );
  // 보이는 로컬 그림으로 올려 둔다 (표지 검사 대상)
  useEffect(() => {
    if (path === null) {
      return;
    }
    watch.shown.set(path, (watch.shown.get(path) ?? 0) + 1);
    return () => {
      const left = (watch.shown.get(path) ?? 1) - 1;
      if (left > 0) watch.shown.set(path, left);
      else watch.shown.delete(path);
    };
  }, [watch, path]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: version 은 표지가 바뀌어 다시 읽을 때의 신호다.
  useEffect(() => {
    let live = true;
    setResult(null);
    setFailed(false);
    if (!remote && path) {
      let request = watch.cache.get(path);
      if (!request) {
        request = readImage(watch, source, path);
        watch.cache.set(path, request);
      }
      void request.then((image) => {
        if (live) setResult(image);
      });
    }
    return () => {
      live = false;
    };
  }, [remote, path, source, watch, version]);
  const reason = failed
    ? S.markdown.imageFailed
    : !remote && !path
      ? S.markdown.imagePath
      : result && result.kind !== 'image'
        ? S.markdown.imageErrors[result.kind]
        : null;
  if (reason)
    return (
      <span className={styles.error} role="status">
        {alt || S.markdown.image}: {reason}
      </span>
    );
  const url = remote ? src : result?.kind === 'image' ? result.dataUrl : null;
  return url ? (
    <img
      src={url}
      alt={alt}
      title={title}
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
    />
  ) : (
    <span>
      {alt || S.markdown.image} · {S.markdown.loading}
    </span>
  );
}

/** 제목 안의 강조·링크도 앵커 이름의 텍스트에 포함한다. */
function plainText(node: ReactNode): string {
  return Children.toArray(node)
    .map((child) =>
      isValidElement<{ children?: ReactNode }>(child)
        ? plainText(child.props.children)
        : String(child),
    )
    .join('');
}

/** 실제 적용 테마 속성을 관찰하므로 시스템 테마 변경도 반영한다. */
function usePreviewTheme(): MermaidTheme {
  const [theme, setTheme] = useState<MermaidTheme>(() =>
    document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light',
  );
  useEffect(() => {
    const observer = new MutationObserver(() =>
      setTheme(document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'),
    );
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    return () => observer.disconnect();
  }, []);
  return theme;
}

/** 다이어그램에 넘길 테마. 코드 블록 컴포넌트의 정체를 바꾸지 않고 테마만 바꾼다 */
const PreviewTheme = createContext<MermaidTheme>('light');

/**
 * 코드 블록. 테마·포커스·새로고침이 바뀌어도 같은 컴포넌트라야 다이어그램이 다시 마운트되지 않아(다시 그리기·확대 뷰어 닫힘
 * 없음) 본문 구성(`baseComponents`) 밖에 둔다
 */
function PreviewCode({ node, children }: ComponentProps<'pre'> & ExtraProps) {
  const theme = useContext(PreviewTheme);
  const lines = lineAttributes(node?.position);
  const child = Children.toArray(children)[0];
  if (!isValidElement<{ className?: string; children?: ReactNode }>(child))
    return <pre {...lines}>{children}</pre>;
  const language = /language-([^\s]+)/.exec(child.props.className ?? '')?.[1] ?? '';
  const body = plainText(child.props.children).replace(/\n$/, '');
  return language.toLowerCase() === 'mermaid' ? (
    <MermaidBlock source={body} theme={theme} lines={lines} />
  ) : (
    <CodeBlock source={body} language={language} lines={lines} />
  );
}

/**
 * 본문 좌표(본문 위 끝에서 잰 세로 거리)와 스크롤 위치를 잇는 값. 위치를 본문 높이에 대한 비율로 바꿔 쓰므로 확대(CSS
 * zoom)한 본문의 좌표와 스크롤 좌표의 차이를 받지 않는다. 잴 수 없으면 null
 */
function scrollMetrics(section: HTMLElement | null, body: HTMLElement | null) {
  if (!section || !body) return null;
  const base = body.getBoundingClientRect();
  if (base.height === 0) return null;
  const style = getComputedStyle(section);
  const before = Number.parseFloat(style.paddingTop) || 0;
  const after = Number.parseFloat(style.paddingBottom) || 0;
  return { section, base, before, height: section.scrollHeight - before - after };
}

/**
 * 화면 좌표의 글자 위치. 표준 조회가 없으면 WebKit 의 옛 조회를 쓰고, 둘 다 없으면 null. 좌표는 `doc` 의 창 기준이라 누른
 * 요소의 문서를 받는다 (분리한 창)
 */
function caretAt(doc: Document, x: number, y: number): CaretPlace | null {
  const lookup = doc as {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  const position = lookup.caretPositionFromPoint?.(x, y);
  if (position) return { node: position.offsetNode, offset: position.offset };
  const range = lookup.caretRangeFromPoint?.(x, y);
  return range ? { node: range.startContainer, offset: range.startOffset } : null;
}

/**
 * HTML은 실행하지 않고 현재 초안을 GFM으로 표시한다. 그림 캐시는 새로고침(`refreshKey`)·진입·포커스마다 교체해 모두 다시
 * 읽는다. 문서의 다시 확인 신호(`checkKey` — 2초 검사·원문 교체)에는 보이는 그림의 파일 표지만 묻고 바뀐 그림만 다시
 * 읽는다 (본문은 다시 그리지 않는다)
 */
export function MarkdownPreview({
  text,
  source,
  viewState,
  refreshKey,
  checkKey = 0,
  scrollPastEnd = false,
  zoomPercent = 100,
  onOpenPath,
  onRevealSource,
  controls,
}: {
  text: string;
  source: PreviewSource;
  viewState: MarkdownViewState;
  refreshKey: string;
  checkKey?: number;
  scrollPastEnd?: boolean;
  zoomPercent?: number;
  /** 로컬 파일 링크를 누르면 루트 기준 경로로 부른다. 주지 않으면 로컬 링크는 글자로만 보인다 */
  onOpenPath?: (path: string) => void;
  /** 우클릭 메뉴에서 고른 원문 줄(1부터)로 편집기를 옮긴다. 주지 않으면 그 항목이 없다 */
  onRevealSource?: (line: number) => void;
  controls?: Ref<PreviewControls>;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const host = useRef<HTMLElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const restoreTarget = useRef<number | null>(viewState.scrollTop);
  const { client, session, path } = source;
  const stableSource = useMemo(() => ({ client, session, path }), [client, session, path]);
  const theme = usePreviewTheme();
  const [focusEpoch, setFocusEpoch] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 파일 새로고침과 포커스는 로컬 이미지 캐시 교체 신호다.
  const watch = useMemo<ImageWatch>(
    () => createImageWatch(),
    [source.client, source.session, source.path, refreshKey, focusEpoch],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: checkKey 는 그림 표지를 다시 확인할 때의 신호다.
  useEffect(() => {
    void checkImages(watch, stableSource);
  }, [checkKey, watch, stableSource]);
  // 창 포커스 복귀: 그림 캐시를 비우고 다시 확인한다. 포커스 갱신 조율기가 보이는 내용 단계로 돌리고, 간격 안에 다시 온
  // 포커스는 건너뛴다 (G4 — 그사이 바뀐 그림은 편집기 표지 검사의 `checkKey` 가 잡는다)
  useEffect(
    () =>
      onFocusRefresh({
        name: 'markdown-preview:images',
        tier: FocusTier.visible,
        run: () => setFocusEpoch((value) => value + 1),
      }),
    [],
  );
  // 큰 문서는 본문을 그리지 않는다 (안내 문구만). 그 안에서는 찾을 것이 없다
  const readable = useMemo(() => canHighlight(countLines(text), text.length), [text]);
  const extraSpace = scrollPastEnd && readable && !!text.trim();
  // 확대된 본문 밖의 여백으로 두어 찾기와 줄 맞춤의 본문 높이에서 제외한다.
  useLayoutEffect(() => {
    const section = host.current;
    const win = section?.ownerDocument.defaultView;
    if (!section || !win || !extraSpace) return;
    const resize = () => {
      const style = win.getComputedStyle(section);
      const line = ((Number.parseFloat(style.lineHeight) || 23) * zoomPercent) / 100;
      const before = Number.parseFloat(style.paddingTop) || 0;
      section.style.paddingBottom = `${Math.max(20, section.clientHeight - line - before)}px`;
    };
    resize();
    const observer = new (win.ResizeObserver ?? ResizeObserver)(resize);
    observer.observe(section, { box: 'border-box' });
    return () => {
      observer.disconnect();
      section.style.removeProperty('padding-bottom');
    };
  }, [extraSpace, zoomPercent]);
  useLayoutEffect(() => {
    restoreTarget.current = viewState.scrollTop;
    const restore = () => {
      if (!host.current || restoreTarget.current === null) return;
      host.current.scrollTop = restoreTarget.current;
    };
    restore();
    const observer = new (
      content.current?.ownerDocument.defaultView?.ResizeObserver ?? ResizeObserver
    )(restore);
    if (content.current) observer.observe(content.current);
    return () => observer.disconnect();
  }, [viewState]);
  /** 본문 좌표가 화면 세로 가운데에 오게 한 번 스크롤한다. 저장된 자리 복원은 그만둔다 */
  const centerOn = useCallback((top: number) => {
    const metrics = scrollMetrics(host.current, content.current);
    if (!metrics) return;
    restoreTarget.current = null;
    metrics.section.scrollTop =
      metrics.before +
      (top / metrics.base.height) * metrics.height -
      metrics.section.clientHeight / 2;
  }, []);
  const scroll = useMemo<PreviewScroll>(
    () => ({
      viewTop() {
        const metrics = scrollMetrics(host.current, content.current);
        if (!metrics || metrics.height <= 0) return 0;
        return (
          ((metrics.section.scrollTop - metrics.before) / metrics.height) * metrics.base.height
        );
      },
      center: centerOn,
    }),
    [centerOn],
  );
  const finder = usePreviewFind({
    frame,
    host,
    content,
    resetKey: viewState,
    enabled: readable,
    scroll,
  });
  const openFind = useRef(finder.openFind);
  openFind.current = finder.openFind;
  // 일회성 호출이다 — 상태로 받으면 다시 마운트될 때 예전 줄로 튄다
  useImperativeHandle(
    controls,
    () => ({
      scrollArea() {
        if (!host.current || !content.current) return null;
        return {
          host: host.current,
          body: content.current,
          release: () => {
            restoreTarget.current = null;
          },
        };
      },
      revealLine(line) {
        const body = content.current;
        if (!body) return;
        const base = body.getBoundingClientRect();
        const marks = [...body.querySelectorAll<HTMLElement>('[data-line]')].map((element) => {
          const rect = element.getBoundingClientRect();
          return {
            start: Number(element.dataset.line),
            end: Number(element.dataset.endLine),
            top: rect.top - base.top,
            height: rect.height,
          };
        });
        const top = previewLineTop(marks, line);
        if (top !== null) centerOn(top);
      },
      openFind: () => openFind.current(),
    }),
    [centerOn],
  );
  // 열기 함수는 렌더마다 새로 올 수 있다. 본문 구성의 재료로 두면 그때마다 코드·그림·Mermaid 가 다시 마운트된다
  const openPath = useRef(onOpenPath);
  openPath.current = onOpenPath;
  const opens = onOpenPath !== undefined;
  // 코드·이미지 컴포넌트를 초안 갱신마다 다시 마운트하지 않아 늦은 결과와 스크롤을 보존한다.
  const baseComponents = useMemo<Components>(
    () => ({
      pre: PreviewCode,
      img({ src, alt, title }) {
        return (
          <PreviewImage
            key={`${src}-${refreshKey}-${focusEpoch}`}
            src={typeof src === 'string' ? src : ''}
            alt={alt ?? ''}
            title={title}
            source={stableSource}
            watch={watch}
          />
        );
      },
      a({ href, children }) {
        const anchor = href?.startsWith('#');
        const external = /^https?:\/\//i.test(href ?? '');
        if (!anchor && !external) {
          const path = opens ? localFilePath(stableSource.path, href ?? '') : null;
          if (path === null) return <span title={S.markdown.localLink}>{children}</span>;
          return (
            <a
              href={href}
              title={path}
              draggable={false}
              onClick={(event) => {
                event.preventDefault();
                openPath.current?.(path);
              }}
            >
              {children}
            </a>
          );
        }
        return (
          <a
            href={href}
            onClick={(event) => {
              event.preventDefault();
              restoreTarget.current = null;
              if (external && href) void stableSource.client.openUrl(href);
              else if (href) {
                let id = href.slice(1);
                try {
                  id = decodeURIComponent(id);
                } catch {
                  return;
                }
                const target = [...(host.current?.querySelectorAll('[id]') ?? [])].find(
                  (element) => element.id === id,
                );
                target?.scrollIntoView({ block: 'start' });
              }
            }}
          >
            {children}
          </a>
        );
      },
    }),
    [stableSource, watch, refreshKey, focusEpoch, opens],
  );
  // 배율만 바뀔 때 Markdown 파싱과 Mermaid 컴포넌트 구성을 반복하지 않는다.
  const rendered = useMemo(() => {
    const headings = new Map<string, number>();
    const components = { ...baseComponents };
    for (const tag of ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'] as const) {
      components[tag] = ({ node, children }) => {
        const slug = plainText(children)
          .toLowerCase()
          .replace(/[^\p{L}\p{N}\s_-]/gu, '')
          .replace(/\s/g, '-');
        const count = headings.get(slug) ?? 0;
        headings.set(slug, count + 1);
        const Tag = tag;
        return (
          <Tag id={`${slug}${count ? `-${count}` : ''}`} {...lineAttributes(node?.position)}>
            {children}
          </Tag>
        );
      };
    }
    return (
      <>
        {readable ? (
          <ReactMarkdown
            skipHtml
            remarkPlugins={[remarkGfm, remarkLocalLinks]}
            rehypePlugins={[rehypeSourceLines]}
            components={components}
            urlTransform={(url, key) => (key === 'src' ? url : defaultUrlTransform(url))}
          >
            {text}
          </ReactMarkdown>
        ) : (
          <p role="status">{S.markdown.tooLarge}</p>
        )}
      </>
    );
  }, [text, readable, baseComponents]);
  const previousZoom = useRef(zoomPercent);
  // 본문 확대 전의 읽던 상대 위치를 보존하며 초기 복원 대상도 함께 조정한다.
  useLayoutEffect(() => {
    const ratio = zoomPercent / previousZoom.current;
    previousZoom.current = zoomPercent;
    if (!host.current || ratio === 1) return;
    const top = host.current.scrollTop * ratio;
    if (restoreTarget.current !== null) restoreTarget.current = top;
    host.current.scrollTop = top;
    viewState.scrollTop = top;
  }, [zoomPercent, viewState]);
  // 사용자가 직접 움직이면 저장된 자리 복원을 그만둔다. 포털(다이어그램 크게 보기)의 조작은 본문을 움직인 것이 아니다
  const releaseRestore = (event: SyntheticEvent<HTMLElement>) => {
    if (event.currentTarget.contains(event.target as Node)) restoreTarget.current = null;
  };
  /** 우클릭한 자리의 메뉴 재료. 단추·원문 펼치기 위와 줄 정보가 없는 곳(큰 문서 안내)에는 이동 항목이 없다 */
  const menuTarget = (event: MouseEvent): PreviewMenuTarget | null => {
    const target = isHTMLElement(event.target) ? event.target : null;
    const body = content.current;
    if (!target || !body?.contains(target)) return null;
    const marked =
      onRevealSource && !target.closest('button, summary')
        ? target.closest<HTMLElement>('[data-line]')
        : null;
    return {
      copy: selectionCopyItems(target),
      line:
        marked && body.contains(marked)
          ? sourceLineAt(marked, caretAt(target.ownerDocument, event.clientX, event.clientY))
          : null,
    };
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: 찾기 줄과 본문이 함께 쓰는 키(다음·이전·닫기)를 한곳에서 받는다.
    <div className={styles.frame} ref={frame} onKeyDown={finder.onKeyDown}>
      {finder.find.open ? (
        <DiffFindBar
          label={S.markdown.findBar}
          state={finder.find}
          onChange={finder.update}
          current={finder.summary.current}
          total={finder.summary.total}
          truncated={finder.summary.truncated}
          contextOnly={false}
          onStep={finder.step}
          onClose={finder.closeFind}
          inputRef={finder.input}
        />
      ) : null}
      {/* 본문만 감싼다 — 찾기 줄의 입력칸은 공용 메뉴(붙여넣기 등)를 그대로 쓴다 */}
      <ContextMenuArea<PreviewMenuTarget>
        className={styles.menuArea}
        resolveTarget={menuTarget}
        items={({ copy, line }) =>
          menuGroups([
            copy,
            line === null
              ? []
              : [{ label: S.markdown.revealSource, onSelect: () => onRevealSource?.(line) }],
          ])
        }
      >
        <section
          // biome-ignore lint/a11y/noNoninteractiveTabindex: 미리보기 스크롤과 문서 저장 단축키를 위해 포커스를 받는다.
          tabIndex={0}
          className={styles.preview}
          ref={host}
          aria-label={S.markdown.preview}
          onPointerDown={releaseRestore}
          onWheel={releaseRestore}
          onKeyDown={releaseRestore}
          onScroll={(event) => {
            if (restoreTarget.current === null) viewState.scrollTop = event.currentTarget.scrollTop;
            else if (Math.abs(event.currentTarget.scrollTop - restoreTarget.current) > 1)
              event.currentTarget.scrollTop = restoreTarget.current;
          }}
        >
          <div
            ref={content}
            style={
              { zoom: zoomPercent / 100, '--preview-zoom': zoomPercent / 100 } as CSSProperties
            }
          >
            <PreviewTheme value={theme}>{rendered}</PreviewTheme>
          </div>
        </section>
      </ContextMenuArea>
    </div>
  );
}
