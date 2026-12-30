import { Button, formatShortcut, Popover, S, shortHash, textInputProps } from '@mgit/ui';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { registerCommand } from '../../command-registry';
import { useCommandShortcut } from '../../components/use-command-shortcut';
import { useSession } from '../../store';
import styles from './CommitForm.module.css';

/** 메시지를 요약·본문으로 나눈다 (첫 빈 줄 기준) */
export function splitMessage(message: string): { summary: string; body: string } {
  const idx = message.indexOf('\n');
  if (idx < 0) {
    return { summary: message, body: '' };
  }
  return { summary: message.slice(0, idx), body: message.slice(idx + 1).replace(/^\n/, '') };
}

/** 요약·본문을 메시지로 합친다. 입력 중에도 불리므로 끝 공백을 지우지 않는다 (지우면 띄어쓰기가 먹힌다) */
export function joinMessage(summary: string, body: string): string {
  return body ? `${summary}\n\n${body}` : summary;
}

/** selector 가 매번 새 배열을 만들면 useShallow 가 같다고 보지 않아 무한 렌더가 난다 */
const NO_OUTPUT: string[] = [];

export type CommitFormMode = 'normal' | 'collapsed' | 'expanded';

/** 커밋 입력란 (CHG-05·06). 요약·본문 분리, 50·72자 가이드, amend, --no-verify, hook 출력 */
export function CommitForm({ mode, onToggle }: { mode: CommitFormMode; onToggle: () => void }) {
  const s = useSession((st) => ({
    message: st.commitMessage,
    amend: st.commitAmend,
    templates: st.commitTemplates,
    noVerify: st.commitNoVerify,
    committing: st.committing,
    error: st.commitError,
    lastHash: st.lastCommitHash,
    staged: st.status.summary.staged,
    conflicted: st.status.summary.conflicted,
    hookOutput:
      st.lastCommitOpId === null
        ? NO_OUTPUT
        : (st.operations[st.lastCommitOpId]?.output ?? NO_OUTPUT),
    setMessage: st.setCommitMessage,
    setAmend: st.setCommitAmend,
    setNoVerify: st.setCommitNoVerify,
    commit: st.commit,
    sign: st.commitSign,
    signingInfo: st.signingInfo,
    setSign: st.setCommitSign,
    secretHits: st.secretHits,
    dismissSecrets: st.dismissSecrets,
    addSecretIgnore: st.addSecretIgnore,
  }));
  const { summary, body } = splitMessage(s.message);
  const canCommit =
    !s.committing && summary.trim() !== '' && s.conflicted === 0 && (s.staged > 0 || s.amend);
  const longBodyLine = body.split('\n').some((l) => l.length > 72);

  const expanded = mode !== 'collapsed';
  const optionId = useId();
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const focusBody = useRef(false);
  // 단추로 펼칠 때만 본문으로 이동한다. 분할선을 키보드로 조절할 때는 초점을 유지한다.
  useLayoutEffect(() => {
    if (expanded && focusBody.current) {
      focusBody.current = false;
      bodyRef.current?.focus();
    }
  }, [expanded]);
  const active = [
    s.amend && S.commit.amend,
    s.noVerify && S.commit.noVerify,
    (s.sign ?? s.signingInfo?.commitSign) && S.commit.sign,
  ]
    .filter(Boolean)
    .join(' · ');
  const ref = useRef<HTMLDivElement>(null);
  // 커밋 단추 툴팁의 키 (사용자가 해제했으면 툴팁 없음)
  const shortcut = useCommandShortcut('commit.execute');
  const shortcutLabel = shortcut ? formatShortcut(shortcut) : undefined;
  // 커밋 입력 영역에만 실행 명령을 등록한다. 키 판정은 공통 디스패처가 맡는다.
  useEffect(() => {
    if (!ref.current) return;
    return registerCommand('commit.execute', ref.current, {
      enabled: () => canCommit,
      run: () => {
        void s.commit();
      },
    });
  }, [canCommit, s.commit]);

  const detailsRef = useRef<HTMLDivElement>(null);
  const optionsRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const [folded, setFolded] = useState(false);
  const [open, setOpen] = useState(false);
  // 폭·언어에 따라 옵션 줄 수가 바뀐다. 본문 최소 높이와 옵션 전체가 들어갈 때만 함께 표시한다.
  useLayoutEffect(() => {
    const details = detailsRef.current;
    const body = bodyRef.current;
    const options = optionsRef.current;
    if (!expanded || !details || !body || !options) {
      setOpen(false);
      return;
    }
    const measure = () => {
      const gap = Number.parseFloat(getComputedStyle(details).rowGap);
      const minBody = Number.parseFloat(getComputedStyle(body).minHeight);
      const required =
        body.getBoundingClientRect().top + minBody + gap + options.getBoundingClientRect().height;
      const fold = required > details.getBoundingClientRect().bottom;
      setFolded(fold);
      if (!fold) setOpen(false);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(details);
    for (const child of details.children) observer.observe(child);
    measure();
    return () => observer.disconnect();
  }, [expanded]);

  const options = (
    <>
      <label className={styles.option}>
        <input
          type="checkbox"
          checked={s.amend}
          onChange={(e) => void s.setAmend(e.target.checked)}
        />
        {S.commit.amend}
      </label>
      <label className={styles.option}>
        <input
          type="checkbox"
          checked={s.noVerify}
          onChange={(e) => s.setNoVerify(e.target.checked)}
        />
        {S.commit.noVerify}
      </label>
      <label
        className={styles.option}
        title={S.commit.signDefault(s.signingInfo?.commitSign ?? false)}
      >
        <input
          type="checkbox"
          checked={s.sign ?? s.signingInfo?.commitSign ?? false}
          onChange={(e) => s.setSign(e.target.checked)}
        />
        {S.commit.sign}
      </label>
    </>
  );
  return (
    <div ref={ref} className={styles.form} data-command-scope="commit-input">
      <input
        {...textInputProps}
        data-commit-message
        className={styles.summary}
        value={summary}
        placeholder={S.commit.summary}
        onChange={(e) => s.setMessage(joinMessage(e.target.value, body))}
        data-too-long={summary.length > 50 ? 'true' : 'false'}
      />
      <div ref={detailsRef} id={optionId} className={styles.details} data-expanded={expanded}>
        {s.templates.length > 0 ? (
          <select
            className={styles.template}
            value=""
            aria-label={S.safety.template}
            onChange={(e) => {
              const t = s.templates[Number(e.target.value)];
              if (t) {
                s.setMessage(t.body);
              }
            }}
          >
            <option value="">{S.safety.templateNone}</option>
            {s.templates.map((t, i) => (
              <option key={t.name} value={i}>
                {t.name}
              </option>
            ))}
          </select>
        ) : null}
        <div className={styles.guide} data-too-long={summary.length > 50 ? 'true' : 'false'}>
          {S.commit.summaryGuide(summary.length)}
          {longBodyLine ? ` · ${S.commit.bodyLineTooLong}` : ''}
        </div>
        <textarea
          {...textInputProps}
          ref={bodyRef}
          className={styles.body}
          value={body}
          placeholder={S.commit.body}
          rows={4}
          onChange={(e) => s.setMessage(joinMessage(summary, e.target.value))}
        />
        <div ref={optionsRef} className={styles.options} data-folded={folded}>
          {options}
        </div>
      </div>
      {s.secretHits ||
      s.error ||
      s.hookOutput.length > 0 ||
      s.lastHash ||
      (!s.staged && !s.amend) ? (
        <div className={styles.feedback} role="status">
          {s.secretHits ? (
            <div className={styles.secrets}>
              <div className={styles.secretsTitle}>
                {S.commit.secretsTitle(s.secretHits.length)}
              </div>
              <div className={styles.hint}>{S.commit.secretsHint}</div>
              <ul className={styles.secretsList}>
                {s.secretHits.map((h) => (
                  <li key={`${h.path}:${h.line}:${h.rule}`} className={styles.secretsItem}>
                    <span className={styles.secretsPath}>
                      {h.path}:{h.line}
                    </span>
                    <span className={styles.secretsRule}>{h.rule}</span>
                    <span className={styles.secretsSnippet}>{h.snippet}</span>
                    <button
                      type="button"
                      className={styles.link}
                      onClick={() => void s.addSecretIgnore({ rule: h.rule, path: null })}
                    >
                      {S.commit.secretsIgnoreRule}
                    </button>
                  </li>
                ))}
              </ul>
              <div className={styles.secretsActions}>
                <Button onClick={() => void s.commit({ ignoreSecrets: true })}>
                  {S.commit.secretsCommitAnyway}
                </Button>
                <Button onClick={s.dismissSecrets}>{S.commit.secretsClose}</Button>
              </div>
            </div>
          ) : null}
          {s.staged === 0 && !s.amend ? (
            <div className={styles.hint}>{S.commit.nothingStaged}</div>
          ) : null}
          {s.error ? <div className={styles.error}>{s.error}</div> : null}
          {s.lastHash && !s.error ? (
            <div className={styles.hint}>{S.commit.done(shortHash(s.lastHash))}</div>
          ) : null}
          {s.hookOutput.length > 0 ? (
            <pre className={styles.hookOutput} title={S.commit.hookOutput}>
              {s.hookOutput.map((l) => (l.startsWith('!') ? l.slice(1) : l)).join('\n')}
            </pre>
          ) : null}
        </div>
      ) : null}
      <div className={styles.actions}>
        {expanded && folded && (
          <>
            <button
              type="button"
              ref={toggleRef}
              className={styles.toggle}
              aria-haspopup="dialog"
              aria-expanded={open}
              title={active || S.commitTool.commitOptions}
              onClick={() => setOpen(!open)}
            >
              {open ? '▾' : '▸'} {active || S.commitTool.commitOptions}
            </button>
            <Popover
              open={open}
              anchor={toggleRef.current}
              label={S.commitTool.commitOptions}
              onClose={(reason) => {
                setOpen(false);
                if (reason === 'escape') toggleRef.current?.focus();
              }}
            >
              <div className={styles.popupOptions}>{options}</div>
            </Popover>
          </>
        )}
        {mode !== 'normal' && (
          <button
            type="button"
            className={styles.toggle}
            aria-controls={optionId}
            aria-expanded={expanded}
            onClick={() => {
              focusBody.current = !expanded;
              onToggle();
            }}
            title={active || S.commitTool.options}
          >
            {expanded ? '▾' : '▸'}{' '}
            {expanded && folded ? S.commit.body : active || S.commitTool.options}
            {body ? ' •' : ''}
          </button>
        )}
        <Button
          variant="primary"
          disabled={!canCommit}
          onClick={() => void s.commit()}
          title={shortcutLabel}
          className={styles.commitButton}
        >
          {s.committing ? S.commit.committing : S.commit.button}
        </Button>
      </div>
    </div>
  );
}
