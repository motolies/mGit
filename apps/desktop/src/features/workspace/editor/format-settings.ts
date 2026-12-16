/** 이스케이프되지 않은 닫는 따옴표를 찾는다. */
function closesQuote(line: string, quote: string): boolean {
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '\\') i++;
    else if (line[i] === quote) return true;
  }
  return false;
}

/** 값과 주석은 재직렬화하지 않고, 확실한 단일 행의 구분자만 정리한다. */
export function formatSettings(text: string, kind: 'dotenv' | 'properties'): string {
  let quote = '';
  let continued = false;
  return text
    .split('\n')
    .map((line) => {
      if (quote) {
        if (closesQuote(line, quote)) quote = '';
        return line;
      }
      if (!continued && (kind === 'properties' ? /^[ \t\f]*[#!]/ : /^[ \t]*#/).test(line))
        return line;
      const previous = continued;
      let end = line.length;
      while (end > 0 && line[end - 1] === '\\') end--;
      continued = (line.length - end) % 2 === 1;
      if (kind === 'properties') {
        if (previous || continued) return line;
        return line.replace(/^([ \t\f]*[^ \t\f:=\\]+)[ \t\f]*[:=][ \t\f]*/, '$1=');
      }
      const match = /^([ \t]*(?:export[ \t]+)?[\w.-]+)[ \t]*=[ \t]*(.*)$/.exec(line);
      if (!match || previous) return line;
      const value = match[2] ?? '';
      const first = value[0];
      if (first && ['"', "'", '`'].includes(first) && !closesQuote(value.slice(1), first)) {
        quote = first;
        continued = false;
        return line;
      }
      return continued || value.startsWith('#') ? line : `${match[1]}=${value}`;
    })
    .join('\n');
}
