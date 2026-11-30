import type { ButtonHTMLAttributes, Ref } from 'react';
import { Icon } from './Icon';
import type { IconName } from './icon-set';
import styles from './ToolButton.module.css';

/** `aria-label`·`aria-pressed` 는 `label`·`pressed` 로 주고 내용은 아이콘 하나다 */
export interface ToolButtonProps
  extends Omit<
    ButtonHTMLAttributes<HTMLButtonElement>,
    'aria-label' | 'aria-pressed' | 'children' | 'type'
  > {
  icon: IconName;
  /** 버튼의 뜻. 아이콘만 보이므로 접근성 이름과 (따로 주지 않으면) 툴팁으로 쓴다 */
  label: string;
  /** 툴팁을 뜻과 다르게 줄 때 (단축키를 붙이거나 꺼진 까닭을 알릴 때) */
  title?: string;
  /** 켜고 끄는 버튼이면 지금 켜져 있는지 */
  pressed?: boolean;
  /** 버튼 요소 (팝오버의 기준 등) */
  ref?: Ref<HTMLButtonElement>;
}

/**
 * 도구 영역의 작은 아이콘 버튼 (24×24, 테두리 없음). 단발 동작과 켜고 끄기에 쓴다 — 여럿 중 하나를 고르는 묶음은
 * `ToolGroup segmented` 안의 `Button size="compact"` 다. 나머지 button 속성(`tabIndex`·`aria-haspopup`·`data-*` 등)은
 * 그대로 넘긴다
 */
export function ToolButton({ icon, label, title, pressed, className, ...rest }: ToolButtonProps) {
  return (
    <button
      {...rest}
      type="button"
      className={className ? `${styles.button} ${className}` : styles.button}
      aria-label={label}
      aria-pressed={pressed}
      title={title ?? label}
    >
      <Icon name={icon} />
    </button>
  );
}
