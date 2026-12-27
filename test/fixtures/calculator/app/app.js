const out = document.getElementById('out');
const keys = document.getElementById('keys');
let [left, op, now] = [null, null, '0'];
const sums = { '+': (a, b) => a + b, '−': (a, b) => a - b, '×': (a, b) => a * b, '÷': (a, b) => a / b };
const show = (v) => (out.textContent = String(v));
function press(k) {
  if (/[\d.]/.test(k)) now = now === '0' && k !== '.' ? k : k === '.' && now.includes('.') ? now : now + k;
  else if (k === 'C') [left, op, now] = [null, null, '0'];
  else if (k === '⌫') now = now.slice(0, -1) || '0';
  else if (k === '±') now = String(-Number(now));
  else {
    const v = op && now !== '' ? sums[op](left, Number(now)) : now === '' ? left : Number(now);
    [left, op, now] = k === '=' ? [null, null, String(Number(v.toPrecision(12)))] : [v, k, ''];
    return show(k === '=' ? now : v);
  }
  show(now || '0');
}
for (const k of ['C', '±', '⌫', '÷', '7', '8', '9', '×', '4', '5', '6', '−', '1', '2', '3', '+', '0', '.', '=']) {
  const b = document.createElement('button');
  b.textContent = k;
  b.className = k === '=' ? 'go' : '÷×−+'.includes(k) ? 'op' : '';
  if (k === '=') b.style.gridColumn = 'span 2';
  b.setAttribute('aria-label', { C: 'Clear', '±': 'Plus or minus', '⌫': 'Delete the last digit', '÷': 'Divide', '×': 'Multiply', '−': 'Minus', '+': 'Plus', '=': 'Equals' }[k] ?? k);
  b.onclick = () => press(k);
  keys.append(b);
}
