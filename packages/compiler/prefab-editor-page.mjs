import { scriptJson } from './editor-http.mjs';

/**
 * The editor page: one screen, exactly the viewport (100vw x 100vh), and neither html nor body ever
 * scrolls. The canvas is the whole page; the workspace bar, the left panel (hierarchy and assets) and the
 * right panel (inspector) float over it and fold away. Only the inside of a panel scrolls.
 */
const css = `
:root{color-scheme:dark;--bg:#0b1020;--panel:#111a2cf0;--line:#263858;--text:#e6edf7;--muted:#9db0c9;--accent:#63d8cf;--danger:#ff8f9c;--warn:#ffd17a;--bar:44px;--gap:8px;--side:300px}
*{box-sizing:border-box}
html,body{margin:0;padding:0;width:100vw;height:100vh;height:100dvh;overflow:hidden;overscroll-behavior:none}
body{position:fixed;inset:0;background:var(--bg);color:var(--text);font:13px/1.4 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;container-type:size;container-name:editor}
button,input,select{font:inherit;color:inherit;background:#0c1424;border:1px solid var(--line);border-radius:6px;padding:5px 8px;min-width:0}
button{cursor:pointer;white-space:nowrap}button:hover{border-color:var(--accent)}button:disabled{opacity:.45;cursor:not-allowed}
button[aria-pressed=true]{border-color:var(--accent);color:var(--accent)}
code{color:#9be9df}
.stage-panel{position:absolute;inset:0;overflow:hidden;background:repeating-conic-gradient(#121c30 0 25%,#0e1728 0 50%) 0/24px 24px;touch-action:none}
.stage-shell{box-sizing:content-box;position:absolute;left:0;top:0;box-shadow:0 12px 35px #0008;border:1px solid #38527a;background:#0b1220}
/* The runtime owns logical canvas sizing and the backing-to-CSS transform. */
#stage{position:relative;width:100%;height:100%;overflow:hidden}.stage-shell canvas{display:block;max-width:none;max-height:none}
.selection-box{position:absolute;border:1px dashed var(--accent);pointer-events:none;display:none}
.anchor-marker{position:absolute;width:13px;height:13px;transform:translate(-50%,-50%);border:1px solid #ffd166;border-radius:50%;box-shadow:0 0 0 3px #ffd16633;pointer-events:none;display:none;z-index:2}
.anchor-marker::before,.anchor-marker::after{content:"";position:absolute;background:#ffd166}.anchor-marker::before{left:5px;top:-5px;width:1px;height:21px}.anchor-marker::after{left:-5px;top:5px;width:21px;height:1px}
.anchor-marker span{position:absolute;left:12px;top:-17px;color:#ffd166;font:10px ui-monospace,SFMono-Regular,Menlo,monospace;white-space:nowrap}
.float{position:absolute;z-index:4;border:1px solid var(--line);border-radius:10px;background:var(--panel);backdrop-filter:blur(8px);box-shadow:0 1px 4px #0008}
/* One row where there is room, two on a narrow page; --bar follows the real height (set by the client). */
.top{left:var(--gap);right:var(--gap);top:var(--gap);min-height:44px;display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:6px 8px;white-space:nowrap;z-index:5}
.top h1{font-size:14px;margin:0 4px 0 2px;color:var(--accent);flex:0 0 auto}
.workspace{display:flex;align-items:center;gap:4px;flex:1 1 260px;min-width:0}
.workspace input{flex:1 1 0;width:0;font:12px ui-monospace,SFMono-Regular,Menlo,monospace}
.top .path{color:var(--muted);overflow:hidden;text-overflow:ellipsis;flex:0 1 auto;min-width:0;max-width:26cqw;font:12px ui-monospace,SFMono-Regular,Menlo,monospace}
.tools{display:flex;gap:4px;flex:0 1 auto;min-width:0}
.status{margin-left:auto;flex:0 1 150px;min-width:0;overflow:hidden;text-overflow:ellipsis;text-align:right;color:var(--muted)}.status.dirty{color:var(--warn)}.status.error{color:var(--danger)}
.side{top:calc(var(--bar) + var(--gap)*2);bottom:var(--gap);width:min(var(--side),calc(50cqw - var(--gap)*2));display:grid;grid-template-rows:auto minmax(0,1fr);overflow:hidden}
.side.left{left:var(--gap)}.side.right{right:var(--gap)}
.side-head{display:flex;align-items:center;gap:6px;padding:6px 8px;border-bottom:1px solid var(--line);min-width:0}
.side-head h2{flex:1 1 auto;font-size:12px;letter-spacing:.04em;color:var(--accent);margin:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.side-head button{padding:2px 7px}
.side-body{min-height:0;overflow:hidden;display:flex;flex-direction:column}
.sec{display:flex;flex-direction:column;min-height:0;flex:1 1 0;border-bottom:1px solid var(--line)}.sec:last-child{border-bottom:0}.sec.folded{flex:0 0 auto}.sec.folded>.sec-body{display:none}
.sec-head{display:flex;align-items:center;gap:6px;padding:5px 8px;background:#0e172a;cursor:pointer;user-select:none;color:var(--muted);font-size:12px}.sec-head::before{content:"▾";color:var(--accent)}.sec.folded>.sec-head::before{content:"▸"}
.sec-head span{margin-left:auto;font:11px ui-monospace,SFMono-Regular,Menlo,monospace;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sec-body{min-height:0;overflow:auto;flex:1 1 0}
body.left-folded .side.left,body.right-folded .side.right{display:none}
.edge{top:calc(var(--bar) + var(--gap)*2);padding:10px 5px;writing-mode:vertical-rl;letter-spacing:.12em;color:var(--accent);display:none;cursor:pointer}
.edge.left{left:var(--gap)}.edge.right{right:var(--gap)}
body.left-folded .edge.left,body.right-folded .edge.right{display:block}
.node-bar{position:sticky;top:0;z-index:1;display:flex;flex-wrap:wrap;gap:3px;padding:6px;background:#111a2c;border-bottom:1px solid var(--line)}.node-bar button,.node-bar select{padding:2px 6px;font-size:12px}.node-bar select{width:62px;padding:2px}
#tree{padding:6px}.tree-node{padding:4px 8px;margin:1px 0;border-radius:5px;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.tree-node:hover{background:#192743}.tree-node.selected{background:#16434c;color:#fff}.tree-node .type{color:var(--muted);font-size:11px;margin-left:5px}
.tree-node .link{margin-left:6px;padding:0 5px;border-radius:4px;font-size:11px;color:#c49cff;border-color:#4b3a78}
.asset-bar{display:flex;gap:4px;padding:6px;border-bottom:1px solid var(--line)}.asset-bar input{flex:1 1 0;width:0}
.asset-tree{padding:4px 6px 10px;overflow-x:hidden}
.asset-row{display:flex;align-items:center;gap:6px;width:100%;padding:3px 6px;border:0;border-radius:5px;background:transparent;text-align:left;font:12px ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--text)}
.asset-row:hover{background:#192743}.asset-row.selected{background:#16434c;color:#fff}
.asset-row .mark{flex:0 0 22px;text-align:center;font-weight:700;font-size:10px;color:var(--muted)}
.asset-row.directory .mark{color:#ffd166}.asset-row.prefab .mark{color:#63d8cf}.asset-row.scene .mark{color:#c49cff}.asset-row.image .mark{color:#ffd166}.asset-row.audio .mark{color:#ff9ac0}
.asset-row .add{flex:0 0 auto;padding:0 6px;border:1px solid #4b3a78;border-radius:4px;color:#c49cff;font-weight:700}.asset-row .add:hover{border-color:var(--accent);color:var(--accent)}
.asset-row .name{flex:1 1 auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.asset-row .size{flex:0 0 auto;color:var(--muted);font-size:10px}
.asset-group{margin:8px 0 2px;padding:2px 6px;color:var(--muted);font:11px ui-monospace,SFMono-Regular,Menlo,monospace;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;direction:rtl;text-align:left}
.asset-note{padding:10px;color:var(--muted);font-size:12px}
.inspector .empty{padding:14px;color:var(--muted)}
.field{display:grid;grid-template-columns:minmax(0,5fr) minmax(0,7fr);gap:8px;align-items:center;padding:4px 10px}.field label{color:var(--muted);font-size:12px}.field input[type=checkbox]{justify-self:start;width:18px;height:18px}.field input,.field select{width:100%}
.note{margin:8px 10px;padding:8px;border:1px solid #3d4d6d;border-radius:6px;color:var(--muted);font-size:12px;overflow-wrap:anywhere}
.note.warn{border-color:#6b5a2c;color:var(--warn)}.note img{display:block;max-width:100%;max-height:220px;margin:6px auto 0;background:repeating-conic-gradient(#1a2540 0 25%,#121c30 0 50%) 0/16px 16px}
.error{white-space:pre-wrap;overflow-wrap:anywhere;margin:8px 10px;color:var(--danger)}.error:empty{display:none}
.zoom{left:50%;bottom:var(--gap);transform:translateX(-50%);display:flex;align-items:center;gap:4px;padding:4px 6px}.zoom button{padding:2px 8px}.zoom output{min-width:46px;text-align:center;color:var(--muted);font:12px ui-monospace,SFMono-Regular,Menlo,monospace}
.empty-state{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:min(620px,calc(100cqw - 32px));max-height:calc(100cqh - var(--bar) - 48px);overflow:auto;padding:22px;display:none}
.empty-state h2{margin:0 0 6px;color:var(--accent);font-size:18px}.empty-state p{margin:6px 0;color:var(--muted)}
.empty-state .row{display:flex;flex-wrap:wrap;gap:6px;margin-top:12px}.empty-state .row input{flex:1 1 100%;font:12px ui-monospace,SFMono-Regular,Menlo,monospace}
.recents{margin-top:14px;display:grid;gap:4px}.recents button{text-align:left;overflow:hidden;text-overflow:ellipsis;font:12px ui-monospace,SFMono-Regular,Menlo,monospace}
body.no-asset .empty-state{display:block}body.no-asset .stage-shell,body.no-asset .zoom{display:none}
/* Nothing is open: there is no hierarchy and nothing to inspect, so those panels stay out of the way. */
body.no-workspace .side,body.no-workspace .edge,body.no-asset .side.right,body.no-asset .edge.right{display:none!important}body.no-asset #sec-hierarchy{display:none}
.menu{z-index:30;min-width:176px;max-width:min(320px,calc(100vw - 8px));max-height:calc(100dvh - 8px);overflow:auto;padding:4px;background:#111a2c}.menu[hidden]{display:none}.menu-head{padding:4px 8px 6px;color:var(--muted);font:11px ui-monospace,SFMono-Regular,Menlo,monospace;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;border-bottom:1px solid var(--line);margin-bottom:4px}.menu button{display:block;width:100%;padding:6px 10px;border:0;border-radius:5px;background:transparent;text-align:left;font-size:13px}.menu button:hover:not(:disabled),.menu button:focus-visible{background:#192743;outline:0}.menu button:disabled{opacity:.45}
#drop-overlay{position:absolute;inset:0;z-index:20;display:none;place-items:center;background:#0b1020d9;border:3px dashed var(--accent);pointer-events:none;text-align:center;font-size:18px;color:var(--accent)}
#drop-overlay small{display:block;margin-top:8px;color:var(--muted);font-size:13px}body.dropping #drop-overlay{display:grid}
dialog{color:var(--text);background:#111a2c;border:1px solid var(--line);border-radius:10px;padding:18px;width:min(640px,calc(100vw - 32px));max-height:calc(100dvh - 32px);overflow:auto}dialog::backdrop{background:#0009}
dialog h3{margin:0 0 8px;color:var(--accent)}dialog p{margin:6px 0;color:var(--muted)}dialog .choices{display:grid;gap:6px;margin:10px 0;max-height:40dvh;overflow:auto}
dialog .choices button{text-align:left;white-space:normal;overflow-wrap:anywhere;font:12px ui-monospace,SFMono-Regular,Menlo,monospace}dialog .row{display:flex;gap:6px;margin-top:10px}dialog .row input{flex:1 1 0;width:0}
.play-mode #play{border-color:var(--accent);color:var(--accent)}.play-mode #tree,.play-mode #asset-tree,.play-mode #node-bar{pointer-events:none;opacity:.6}.play-mode .selection-box,.play-mode .anchor-marker{display:none!important}
.read-only #save,.read-only #node-bar,.read-only .asset-row .add,body.no-asset .asset-row .add{display:none}
.agent-view .side,.agent-view .edge,.agent-view .zoom,.agent-view .workspace,.agent-view .top .path{display:none!important}
/* Query the editor's own box: it may sit in a split pane narrower than the window. */
@container editor (max-width:1180px){.top .path{display:none}.top h1{display:none}}
@container editor (max-width:900px){.tools button{padding:5px 6px}.status{flex-basis:80px}.workspace .label{display:none}}
@container editor (max-width:640px){.status{display:none}.workspace{flex-basis:100%}.top{gap:4px}.tools button{padding:5px}.asset-row .size{display:none}}
`;

const control = (id, label, title, extra = '') =>
  `<button id="${id}" title="${title}"${extra}>${label}</button>`;

export function editorHtml(engineFiles, assetPath, token) {
  const tags = engineFiles
    .map((file) => `<script src="/__editor/engine/${file}"></script>`)
    .join('\n');
  const assetLabel = assetPath && /\.ls$/i.test(assetPath) ? 'Scene' : 'Prefab';
  const opener = (prefix) =>
    `<input id="${prefix}-path" spellcheck="false" autocomplete="off" aria-label="Workspace path" placeholder="貼上目錄、.lh 或 .ls 的完整路徑，或直接把它拖進視窗">` +
    control(`${prefix}-open`, '開啟', '開啟這個路徑') +
    control(
      `${prefix}-folder`,
      '<span class="label">選</span>資料夾…',
      '用系統視窗選一個目錄當工作區',
    ) +
    control(
      `${prefix}-file`,
      '<span class="label">選</span>檔案…',
      '用系統視窗選一個 .lh / .ls，自動找到它的工作區',
    );
  return `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Zhuda ${assetLabel} Editor</title><style>${css}</style></head><body class="no-asset no-workspace">
<main class="stage-panel" id="stage-panel"><div class="stage-shell" id="stage-shell"><div id="stage"></div><div id="selection-box" class="selection-box"></div><div id="anchor-marker" class="anchor-marker"><span>anchor</span></div></div>
<section class="float empty-state" id="empty-state" aria-label="Open a workspace"><h2>豬大 Prefab 工作台</h2><p id="empty-lead">把任何目錄拖進來，它就是工作區；把 .lh Prefab 或 .ls Scene 拖進來，會自動找到它所在的專案。</p><p>編輯與存檔都直接作用在磁碟上的原始檔，不會複製副本。</p><div class="row">${opener('empty')}</div><div class="recents" id="recents"></div></section></main>
<header class="float top"><h1>豬大 ${assetLabel}</h1><div class="workspace">${opener('workspace')}${control('workspace-up', '↑', '把上一層目錄當成工作區')}</div><div class="path" id="path"></div><div class="tools">${control('play', '▶ Play', 'Loading preview controller', ' disabled')}${control('agent-view', 'Agent View', 'Fit the canvas for an agent screenshot')}${control('undo', '↶', 'Undo (Ctrl+Z)')}${control('redo', '↷', 'Redo (Ctrl+Y)')}${control('reload', 'Reload', '從磁碟重新讀取')}${control('save', 'Save', '寫回原始檔 (Ctrl+S)')}</div><div class="status" id="status">Loading…</div></header>
<aside class="float side left" id="left-panel" aria-label="Hierarchy and assets"><div class="side-head"><h2>階層 · 資產</h2>${control('left-fold', '⟨', '收起左側面板')}</div><div class="side-body">
<section class="sec" id="sec-hierarchy"><div class="sec-head" data-fold="sec-hierarchy">Hierarchy<span id="hierarchy-count"></span></div><div class="sec-body"><div class="node-bar" id="node-bar"><select id="node-type" title="新節點的類型" aria-label="New node type"><option>Sprite</option><option>Image</option><option>Text</option><option>Box</option></select>${control('node-add', '＋ 子節點', '在選取的節點底下新增一個子節點')}${control('node-duplicate', '複製', '複製選取的節點與它的子節點 (Ctrl+D)')}${control('node-up', '↑', '上移一格：較早繪製，會被後面的蓋住')}${control('node-down', '↓', '下移一格：較晚繪製，蓋在前面的上面')}${control('node-delete', '刪除', '刪除選取的節點與它的子節點 (Delete)')}</div><div id="tree"></div></div></section>
<section class="sec" id="sec-assets"><div class="sec-head" data-fold="sec-assets">Assets<span id="asset-count"></span></div><div class="sec-body"><div class="asset-bar"><input id="asset-search" type="search" spellcheck="false" placeholder="搜尋工作區內的 Prefab / Scene">${control('asset-all', '全部 Prefab', '列出工作區內所有 .lh / .ls', ' aria-pressed="false"')}</div><div id="asset-tree" class="asset-tree" aria-label="Workspace files"></div></div></section>
</div></aside>
${control('left-unfold', '階層 · 資產', '展開左側面板', ' class="float edge left"')}
<aside class="float side right inspector" id="right-panel" aria-label="Inspector"><div class="side-head"><h2>Inspector</h2>${control('right-fold', '⟩', '收起右側面板')}</div><div class="side-body"><div class="sec-body"><div id="file-info"></div><div id="warnings"></div><div id="inspector"><div class="empty">選擇一個節點開始編輯。</div></div><div id="error" class="error" role="alert"></div></div></div></aside>
${control('right-unfold', 'Inspector', '展開右側面板', ' class="float edge right"')}
<div class="float zoom" id="zoom" aria-label="Zoom">${control('zoom-out', '−', '縮小')}<output id="zoom-value">100%</output>${control('zoom-in', '+', '放大')}${control('zoom-fit', '符合畫面', '把整個資產放進可見範圍')}</div>
<div id="drop-overlay"><div>放開以開啟<small>目錄會成為工作區；.lh / .ls 會自動找到它所在的專案。開啟的是磁碟上的原始檔。</small></div></div>
<div class="float menu" id="context-menu" role="menu" hidden></div>
<dialog id="locate-dialog"><h3 id="locate-title"></h3><p id="locate-text"></p><div class="choices" id="locate-choices"></div><div class="row"><input id="locate-path" spellcheck="false" autocomplete="off" placeholder="完整路徑">${control('locate-open', '開啟', '開啟這個路徑')}${control('locate-cancel', '取消', '關閉')}</div></dialog>
<script>window.__ZHUDA_EDITOR_TOKEN__=${scriptJson(token)};window.__ZHUDA_EDITOR_ENGINE_FILES__=${scriptJson(engineFiles)};</script>${tags}<script type="module" src="/__editor/editor.js"></script></body></html>`;
}
