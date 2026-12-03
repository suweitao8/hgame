// 后台标签页的最小 CDP 封装（Node ≥ 22 自带 WebSocket）：新开的标签页不抢前台焦点，可以和别的浏览器自动化并行。
// 用法：const tab = await openTab('https://aistudio.google.com/generate-speech'); await tab.evaluate(() => document.title); await tab.close();
//       click / setValue 的第一个参数是「在页面里找元素」的函数（源码会被送到页面执行），其余参数原样传入。

export async function openTab(url, { port = 9222 } = {}) {
  const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  const ws = new WebSocket(version.webSocketDebuggerUrl);
  let seq = 0;
  const pending = new Map();
  const listeners = new Set();
  let sessionId = null;
  const send = (method, params = {}, session) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params, ...(session ? { sessionId: session } : {}) }));
  });
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    // 事件（Network.*、Browser.download* 等）转给 listen 的订阅者，只收本标签页会话的
    if (!msg.id) { if (sessionId && msg.sessionId === sessionId) for (const fn of listeners) fn(msg.method, msg.params); return; }
    if (!pending.has(msg.id)) return;
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(new Error(`${msg.error.message} (${msg.error.code})`)); else resolve(msg.result);
  };
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('CDP 连接失败')); });
  const { targetId } = await send('Target.createTarget', { url, background: true });
  ({ sessionId } = await send('Target.attachToTarget', { targetId, flatten: true }));
  const call = (method, params) => send(method, params, sessionId);

  const evaluate = async (fn, ...args) => {
    const expression = typeof fn === 'function' ? `(${fn})(${args.map((a) => JSON.stringify(a)).join(',')})` : String(fn);
    const res = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
    return res.result.value;
  };
  const waitFor = async (fn, { timeout = 30000, interval = 500, label = 'condition', args = [] } = {}) => {
    const deadline = Date.now() + timeout;
    let last;
    while (Date.now() < deadline) {
      try { last = await evaluate(fn, ...args); if (last) return last; } catch (error) { last = error.message; }
      await new Promise((resolve) => setTimeout(resolve, interval));
    }
    throw new Error(`等待超时：${label}（最后状态 ${JSON.stringify(last)?.slice(0, 200)}）`);
  };
  const clickAt = async (x, y) => {
    await call('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await call('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await call('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  };
  const locate = (finder, args) => evaluate((f, a) => {
    const el = (0, eval)(`(${f})`)(...a);
    if (!el) throw new Error('找不到元素');
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height };
  }, finder.toString(), args);
  // 点元素中心（页面内真实鼠标事件）
  const click = async (finder, ...args) => {
    const r = await locate(finder, args);
    if (!r.w || !r.h) throw new Error('元素不可见，无法点击');
    await clickAt(r.x, r.y);
  };
  // 页面内 el.click()：有些控件（如 AI Studio 的「Create new dialog」卡片）收不到 CDP 鼠标事件，只认脚本点击
  const jsClick = (finder, ...args) => evaluate((f, a) => {
    const el = (0, eval)(`(${f})`)(...a);
    if (!el) throw new Error('找不到元素');
    el.click();
    return true;
  }, finder.toString(), args);
  const press = async (key, { code = key, keyCode = 0, modifiers = 0 } = {}) => {
    await call('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode, modifiers });
    await call('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode, modifiers });
  };
  const insertText = (text) => call('Input.insertText', { text });
  // 给输入框赋值并触发框架的 input / change 事件
  const setValue = async (finder, value, ...args) => evaluate((f, a, v) => {
    const el = (0, eval)(`(${f})`)(...a);
    if (!el) throw new Error('找不到输入框');
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return el.value;
  }, finder.toString(), args, value);
  const close = () => send('Target.closeTarget', { targetId }).then(() => ws.close());
  // 订阅本标签页的 CDP 事件：listen((method, params) => {}) 返回取消订阅函数
  const listen = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
  const browserCall = (method, params) => send(method, params);
  return { targetId, sessionId, evaluate, waitFor, click, jsClick, clickAt, press, insertText, setValue, listen, close, call, browserCall };
}
