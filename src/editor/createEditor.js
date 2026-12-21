import { Color, Group, ObjectLoader, Raycaster, Scene, Vector2, Vector3, TextureLoader } from "three";
import { SceneWorkspace } from "./SceneWorkspace.js";
import { TransformControls } from "three/addons/controls/TransformControls.js";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { createWorkspaceStore } from "../app/WorkspaceStore.js";
import { ggeApi } from "../app/api.js";
import { createDefaultEditorScene } from "../graphics/createDefaultEditorScene.js";

const esc = (s) => String(s).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const LAYOUT_KEY = "gge.editor.layout.v2";
const ICON_PATHS = {
  select: '<path d="M5 3 20 17l-6 .8-2.5 4.2-3-8.1L5 3Z"/>',
  move: '<path d="M12 2v20M2 12h20M12 2l-3 3m3-3 3 3M22 12l-3-3m3 3-3 3M12 22l-3-3m3 3 3-3M2 12l3-3m-3 3 3 3"/>',
  rotate: '<path d="M20 7v5h-5"/><path d="M20 12a8 8 0 1 1-2.35-5.65L20 9"/>',
  scale: '<path d="M8 3H3v5M16 3h5v5M3 16v5h5M21 16v5h-5"/><path d="M8 8l-5-5m13 5 5-5M8 16l-5 5m13-5 5 5"/>',
  duplicate: '<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/>',
  trash: '<path d="M4 7h16M10 11v6m4-6v6M6 7l1 14h10l1-14M9 7V4h6v3"/>',
  focus: '<path d="M8 3H3v5M16 3h5v5M3 16v5h5M21 16v5h-5"/><circle cx="12" cy="12" r="3"/>',
  sparkles: '<path d="m12 3 1.7 5.3L19 10l-5.3 1.7L12 17l-1.7-5.3L5 10l5.3-1.7L12 3Z"/><path d="m19 16 .8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8L19 16ZM5 2l.7 2.3L8 5l-2.3.7L5 8l-.7-2.3L2 5l2.3-.7L5 2Z"/>',
  cube: '<path d="m12 2 9 5v10l-9 5-9-5V7l9-5Z"/><path d="m3.5 7.5 8.5 5 8.5-5M12 12.5V22"/>',
  folder: '<path d="M3 6a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6Z"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9" r="1.5"/><path d="m21 15-5-5L5 20"/>',
  light: '<path d="M9 18h6m-5 4h4"/><path d="M8.2 14.5A7 7 0 1 1 15.8 14.5c-.9.7-1.3 1.7-1.3 2.5h-5c0-.8-.4-1.8-1.3-2.5Z"/>',
  camera: '<rect x="3" y="6" width="18" height="14" rx="2"/><path d="m8 6 1.5-2h5L16 6"/><circle cx="12" cy="13" r="4"/>',
  object: '<circle cx="12" cy="12" r="7"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3"/>',
  chevronRight: '<path d="m9 18 6-6-6-6"/>',
  chevronDown: '<path d="m6 9 6 6 6-6"/>',
  minus: '<path d="M5 12h14"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
  save: '<path d="M5 3h12l4 4v14H3V3h2Z"/><path d="M7 3v6h10V3M7 21v-8h10v8"/>',
  open: '<path d="M3 7h7l2 2h9v10H3V7Z"/><path d="M3 7V5a2 2 0 0 1 2-2h5l2 2"/>',
  lock: '<rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 1 1 8 0v3"/>',
  edit: '<path d="m14 5 5 5M4 20l4.5-1 10-10a2.1 2.1 0 0 0-3-3l-10 10L4 20Z"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  copy: '<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/>',
};
function icon(name, className = "icon") { return '<svg class="' + className + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (ICON_PATHS[name] || ICON_PATHS.object) + '</svg>'; }
function createSceneOrbitControls(camera, element) {
  const controls = new OrbitControls(camera, element);
  const direction = new Vector3();
  camera.getWorldDirection(direction);
  controls.target.copy(camera.position).addScaledVector(direction, 5);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.enablePan = true;
  controls.screenSpacePanning = true;
  controls.panSpeed = 0.72;
  controls.rotateSpeed = 0.62;
  controls.zoomSpeed = 0.85;
  controls.minDistance = 0.05;
  controls.maxDistance = Infinity;
  controls.update();
  return controls;
}
export function createEditor(root, { workspaceStore = createWorkspaceStore() } = {}) {
  root.innerHTML = `
  <main class="app-shell">
    <header class="topbar"><a class="wordmark" href="/" aria-label="Graphics Game Engine"><span class="wordmark__copy"><strong>GRAPHICS GAME ENGINE</strong></span></a>
      <div class="topbar__right"><i class="status-dot" id="engine-status-dot"></i><span id="engine-status">STARTING</span><span class="version-label">0.1.0</span></div></header>
    <nav class="menubar"><div class="menu-group"><button data-menu="project" aria-haspopup="menu" aria-expanded="false">Project</button><button data-menu="edit" aria-haspopup="menu" aria-expanded="false">Edit</button><button data-menu="view" aria-haspopup="menu" aria-expanded="false">View</button><button class="scene-menu-button" data-action="toggle-scene-fullscreen" aria-pressed="false" title="Toggle Preview full screen">Fullscreen</button><button data-menu="help" aria-haspopup="menu" aria-expanded="false">Help</button></div><span class="menu-context" id="project-name">UNTITLED PROJECT</span><div class="menu-actions"><button data-action="save" title="Save project">${icon("save")}<span>Save</span></button><button data-action="open-project" title="Open project">${icon("open")}<span>Open</span></button></div><div class="menu-popover" id="menu-popover" role="menu" aria-label="Editor menu" hidden></div></nav>
    <div class="toolbar">
      <div class="toolbar-scroll">
        <div class="tool-group" aria-label="Scene tools">
          <button class="tool-button is-active" data-tool="select" title="Select (Q)">${icon("select")}<span>Select</span></button>
          <button class="tool-button" data-tool="translate" title="Move (W)">${icon("move")}<span>Move</span></button>
          <button class="tool-button" data-tool="rotate" title="Rotate (E)">${icon("rotate")}<span>Rotate</span></button>
          <button class="tool-button" data-tool="scale" title="Scale (R)">${icon("scale")}<span>Scale</span></button>
        </div>
        <span class="toolbar-divider"></span>
        <div class="tool-group" aria-label="Object actions">
          <button class="tool-button" data-action="duplicate" title="Duplicate selected object">${icon("duplicate")}<span>Duplicate</span></button>
          <button class="tool-button" data-action="delete" title="Delete selected object">${icon("trash")}<span>Delete</span></button>
          <button class="tool-button" data-action="frame" title="Frame selected object">${icon("focus")}<span>Frame</span></button>
          <button class="tool-button" data-action="demo" title="Open or remove the Material Lab">${icon("sparkles")}<span>Material Lab</span></button>
        </div>
      </div>
      <span class="toolbar-hint" id="selection-label">No selection</span>
      </div>
    <section class="editor-workspace" id="editor-workspace">
      <aside class="editor-panel hierarchy-panel" data-panel="Hierarchy"><div class="panel-heading"><strong>GRAPH</strong><button class="panel-collapse" data-collapse="Hierarchy" title="Collapse Hierarchy" aria-label="Collapse Hierarchy" aria-expanded="true">${icon("minus")}</button></div><div class="panel-toolbar"><label class="search-box">${icon("search")}<input id="hierarchy-search" type="search" placeholder="Search objects" autocomplete="off"></label><button class="small-action" data-action="create-group" title="Create group">${icon("plus")}<span>Group</span></button></div><div class="hierarchy-tree" id="hierarchy-tree"></div></aside>
      <div class="panel-splitter splitter-left" data-split="left" role="separator" aria-label="Resize Hierarchy panel" aria-orientation="vertical" tabindex="0"></div>
      <main class="viewport" id="viewport" aria-label="3D scene viewport">
        <div class="viewport-heading">
          <span class="viewport-title-button">3D VIEWPORT</span>
          <div class="scene-switcher">
            <div class="scene-picker" id="scene-picker">
              <button class="scene-picker-trigger" id="scene-select-trigger" type="button" aria-haspopup="listbox" aria-expanded="false">
                <span class="picker-label">Loading scene…</span>${icon("chevronDown")}
              </button>
              <div class="picker-popover scene-picker-popover" id="scene-select-popover" role="listbox" aria-label="Select scene" hidden></div>
            </div>
            <button class="small-action" data-action="create-scene" title="Create scene" aria-label="Create scene">+</button>
            <button class="small-action" data-action="scene-options" title="Scene options" aria-label="Scene options">${icon("more")}</button>
            <button class="small-action scene-fullscreen-exit" data-action="exit-scene-fullscreen" title="Exit full screen" aria-label="Exit full screen">×</button>
          </div>
        </div>
        <div class="viewport-status-overlay" id="viewport-status-overlay" role="alert" hidden>
          <section class="viewport-status-card">
            <strong>3D RENDERER COULD NOT START</strong>
            <p>The editor is open, but this device has not initialized a compatible GGE graphics backend. The scene cannot be drawn yet.</p>
            <details><summary>Technical details</summary><pre id="viewport-status-detail"></pre></details>
          </section>
        </div>
      </main>
      <div class="panel-splitter splitter-right" data-split="right" role="separator" aria-label="Resize Inspector panel" aria-orientation="vertical" tabindex="0"></div>
      <aside class="editor-panel inspector-panel" data-panel="Inspector"><div class="panel-heading"><strong>INSPECTOR</strong><button class="panel-collapse" data-collapse="Inspector" title="Collapse Inspector" aria-label="Collapse Inspector" aria-expanded="true">${icon("minus")}</button></div><div class="panel-toolbar inspector-toolbar"><label class="search-box">${icon("search")}<input id="inspector-search" type="search" placeholder="Search properties" autocomplete="off"></label></div><div class="inspector-content" id="inspector-content"><div class="empty-state">Select an object in Graph to inspect its properties.</div></div></aside>
      <div class="panel-splitter splitter-bottom" data-split="bottom" role="separator" aria-label="Resize bottom dock" aria-orientation="horizontal" tabindex="0"></div>
      <section class="bottom-dock">
        <section class="editor-panel project-panel" data-panel="Project">
          <div class="panel-heading"><strong>ASSETS BROWSER</strong><button class="panel-collapse" data-collapse="Project" title="Collapse Project" aria-label="Collapse Project" aria-expanded="true">${icon("minus")}</button></div>
          <div class="panel-toolbar"><label class="search-box">${icon("search")}<input id="project-search" type="search" placeholder="Search assets browser" autocomplete="off"></label></div>
          <div class="project-tree" id="project-tree"></div>
        </section>
        <div class="bottom-splitter project-splitter" data-split="project" role="separator" aria-label="Resize Project panel" aria-orientation="vertical" tabindex="0"></div>
        <section class="editor-panel asset-panel" data-panel="Asset Browser">
          <div class="panel-heading"><strong>ASSETS</strong><div class="panel-heading-actions"><button class="small-action" data-action="import" title="Import assets">${icon("plus")}<span>Import</span></button><button class="panel-collapse" data-collapse="Asset Browser" title="Collapse Assets" aria-label="Collapse Assets" aria-expanded="true">${icon("minus")}</button></div></div>
          <div class="asset-toolbar"><label class="search-box">${icon("search")}<input id="asset-search" type="search" placeholder="Search assets" autocomplete="off"></label><span id="asset-count">0 assets</span></div>
          <div class="asset-grid" id="asset-grid"></div>
        </section>
        <div class="bottom-splitter console-splitter" data-split="console" role="separator" aria-label="Resize Console panel" aria-orientation="vertical" tabindex="0"></div>
        <section class="editor-panel console-panel" data-panel="Console">
          <div class="panel-heading"><strong>CONSOLE</strong><div class="panel-heading-actions"><button class="small-action" data-action="clear-console">Clear</button><button class="panel-collapse" data-collapse="Console" title="Collapse Console" aria-label="Collapse Console" aria-expanded="true">${icon("minus")}</button></div></div>
          <div class="console-output" id="console-output" aria-live="polite"></div>
        </section>
      </section>
      <nav class="mobile-main-nav" id="mobile-main-nav" aria-label="Main workspace">
        <button type="button" data-main-panel="Graph" aria-selected="true">Graph</button>
        <button type="button" data-main-panel="Preview" aria-selected="false">Preview</button>
        <button type="button" data-main-panel="Inspector" aria-selected="false">Inspector</button>
      </nav>
      <nav class="mobile-dock-nav" id="mobile-dock-nav" aria-label="Workspace dock">
        <button type="button" data-dock-panel="Project" aria-selected="true">Assets Browser</button>
        <button type="button" data-dock-panel="Asset Browser" aria-selected="false">Assets</button>
        <button type="button" data-dock-panel="Console" aria-selected="false">Console</button>
      </nav>
    </section>
    
    <input id="asset-input" type="file" accept=".glb,.gltf,.png,.jpg,.jpeg,.webp" multiple hidden><input id="project-input" type="file" accept=".gge,.json" hidden><div class="editor-context-menu" id="editor-context-menu" role="menu" hidden></div><div class="toast" id="editor-toast" role="status"></div>
  </main>`;
  const $ = s => root.querySelector(s), viewport=$("#viewport"), status=$("#engine-status"), dot=$("#engine-status-dot");
  const hierarchy=$("#hierarchy-tree"), inspector=$("#inspector-content"), assetsEl=$("#asset-grid"), projectTree=$("#project-tree"), toast=$("#editor-toast"), contextMenu=$("#editor-context-menu");
  let engine=null, scene=null, gizmo=null, selected=null, mode="select", assets=[], toastTimer, pendingProject=null;
  let sceneWorkspace=null, contextTarget=null, longPressTimer=0, suppressClickUntil=0, suppressClickTarget=null, longPressOrigin=null;
  let activeBackend="WEBGPU";
  let demoGroup=null, demoRestore=null;
  const expandedNodes = new Set();
  const selectedObjects = new Set();
  const selectedAssets = new Set();
  let objectRangeAnchor = null, assetRangeAnchor = null;
  const projectExpanded = new Set(["scenes","assets","models","textures"]);
  function logConsole(message,level="info"){const output=$("#console-output");if(!output)return;const line=document.createElement("p"),time=document.createElement("time"),body=document.createElement("span");time.textContent=new Date().toLocaleTimeString("en-GB",{hour12:false});body.className="console-"+level;body.textContent=String(message);line.append(time,body);output.append(line);output.scrollTop=output.scrollHeight;}
  const notify = msg => { toast.textContent=msg; toast.classList.add("show"); clearTimeout(toastTimer); toastTimer=setTimeout(()=>toast.classList.remove("show"),2200); logConsole(msg); };
  const label = o => o.name || o.type || "Object";
  const isPickable = o => o !== scene && !o.userData?.ggeEnvironment && o.type !== "TransformControlsPlane" && !(gizmo && (o === gizmo.getHelper() || gizmo.getHelper().getObjectById(o.id)));
  function drawTree() {
    const focusedUuid=hierarchy.contains(document.activeElement)?document.activeElement.closest("[data-uuid]")?.dataset.uuid:null;
    const treeScene=scene||pendingProject;if(!treeScene){hierarchy.innerHTML = '<div class="empty-state">No scene loaded.</div>';return;}
    const query=$("#hierarchy-search").value.trim().toLowerCase();
    const contains=(o)=>!query||label(o).toLowerCase().includes(query)||o.children.some(contains);
    const render=(parent,depth=0)=>parent.children.filter(isPickable).filter(contains).map(o=>{
      const children=o.children.filter(isPickable);
      const expanded=!!query||expandedNodes.has(o.uuid);
      const arrow=children.length?'<button class="tree-expander" data-expand="'+o.uuid+'" aria-expanded="'+expanded+'" aria-label="'+(expanded?"Collapse":"Expand")+' '+esc(label(o))+'">'+icon(expanded?"chevronDown":"chevronRight")+"</button>":'<span class="tree-expander-spacer"></span>';
      const locked=!!o.userData?.ggeLocked;
      const row='<div class="tree-entry" style="--depth:'+depth+'">'+arrow+'<button class="tree-row '+(selectedObjects.has(o.uuid)||o===selected?"selected":"")+'" aria-pressed="'+selectedObjects.has(o.uuid)+'" data-uuid="'+o.uuid+'" data-context-object="'+o.uuid+'">'+icon(o.isMesh?"cube":o.isGroup?"folder":o.isLight?"light":o.isCamera?"camera":"object","tree-icon")+'<span class="tree-name">'+esc(label(o))+'</span>'+(locked?icon("lock","tree-lock"):"")+'<small>'+esc(o.type)+'</small></button></div>';
      return '<div class="tree-node">'+row+(children.length&&expanded?'<div class="tree-children">'+render(o,depth+1)+'</div>':"")+'</div>';
    }).join("");
    const rows=render(treeScene);
    hierarchy.innerHTML='<div class="tree-root">'+icon("folder")+'<strong>Scene</strong></div>'+(rows||'<div class="empty-state">No matching objects.</div>');
    if(focusedUuid)hierarchy.querySelector('[data-uuid="'+focusedUuid+'"]')?.focus({preventScroll:true});
  }
  const num=(name,key,v)=>`<label class="property-field"><span>${name}</span><input type="number" step=".01" data-prop="${key}" value="${Number(v).toFixed(3)}"></label>`;
  function drawInspector(){
    if(selectedObjects.size>1){inspector.innerHTML='<section class="property-section multi-selection-summary"><h3>SELECTION</h3><strong>'+selectedObjects.size+' objects selected</strong><p>Transform and component editing are paused for multi-selection. Use the Hierarchy context menu to duplicate, lock, or delete the selected objects.</p></section>';return;}
    if(!selected){inspector.innerHTML='<p class="empty-state">Select an object to inspect its properties.</p>';return;}
    const p=selected.position,r=selected.rotation,s=selected.scale,m=Array.isArray(selected.material)?selected.material[0]:selected.material,locked=isObjectLocked(selected);
    inspector.innerHTML=`<section class="property-section"><h3>OBJECT <small>${esc(selected.type.toUpperCase())}</small></h3><label class="property-field"><span>Name</span><input type="text" data-prop="name" value="${esc(selected.name)}"></label><label class="property-field"><span>Visible</span><input type="checkbox" data-prop="visible" ${selected.visible?"checked":""}></label><label class="property-field"><span>Lock editing</span><input type="checkbox" data-prop="ggeLocked" ${locked?"checked":""}></label></section>
      <section class="property-section"><h3>TRANSFORM</h3><h4>POSITION</h4><div class="vector-grid">${num("X","position.x",p.x)}${num("Y","position.y",p.y)}${num("Z","position.z",p.z)}</div><h4>ROTATION · RADIANS</h4><div class="vector-grid">${num("X","rotation.x",r.x)}${num("Y","rotation.y",r.y)}${num("Z","rotation.z",r.z)}</div><h4>SCALE</h4><div class="vector-grid">${num("X","scale.x",s.x)}${num("Y","scale.y",s.y)}${num("Z","scale.z",s.z)}</div></section>
      ${m?`<section class="property-section"><h3>MATERIAL <small>${esc(m.type.toUpperCase())}</small></h3>${m.color?`<label class="property-field"><span>Base Color</span><input type="color" data-prop="material.color" value="#${m.color.getHexString()}"></label>`:""}${Number.isFinite(m.roughness)?num("Roughness","material.roughness",m.roughness):""}${Number.isFinite(m.metalness)?num("Metalness","material.metalness",m.metalness):""}</section>`:""}<section class="property-section"><h3>COMPONENTS</h3><p class="component-row">Transform · Active</p>${selected.isMesh?`<div class="component-card"><strong>Mesh Renderer</strong><label class="property-field"><span>Cast Shadows</span><input type="checkbox" data-prop="castShadow" ${selected.castShadow?"checked":""}></label><label class="property-field"><span>Receive Shadows</span><input type="checkbox" data-prop="receiveShadow" ${selected.receiveShadow?"checked":""}></label><label class="property-field"><span>Frustum Culling</span><input type="checkbox" data-prop="frustumCulled" ${selected.frustumCulled?"checked":""}></label></div>`:""}<p class="component-row">${esc(selected.type)} · Scene Object</p></section>`;
    filterInspector();
  }
  function filterInspector(){const query=$("#inspector-search").value.trim().toLowerCase();inspector.querySelectorAll(".property-section").forEach(section=>{section.hidden=!!query&&!section.textContent.toLowerCase().includes(query);});}
  function isObjectLocked(object){for(let current=object;current&&current!==scene;current=current.parent)if(current.userData?.ggeLocked)return true;return !!sceneWorkspace?.active?.locked;}
  function select(o,{additive=false,toggle=false}={}){
    const next=o&&isPickable(o)?o:null;
    if(!additive&&!toggle)selectedObjects.clear();
    if(next){if(toggle&&selectedObjects.has(next.uuid))selectedObjects.delete(next.uuid);else selectedObjects.add(next.uuid);}
    selected=next&&selectedObjects.has(next.uuid)?next:null;
    if(!selected&&selectedObjects.size){const active=scene||pendingProject;selected=active?.getObjectByProperty("uuid",[...selectedObjects].at(-1))||null;}
    if(!selectedObjects.size)selected=null;
    if(gizmo){if(selected&&selectedObjects.size===1&&mode!=="select"&&!isObjectLocked(selected))gizmo.attach(selected);else gizmo.detach();}
    $("#selection-label").textContent=selectedObjects.size>1?selectedObjects.size+" objects selected":selected?label(selected):"No selection";
    drawTree();drawInspector();workspaceStore.setSelection({objectIds:[...selectedObjects],assetIds:[...selectedAssets]});
  }
  function selectObjectRange(target){
    const visible=[...hierarchy.querySelectorAll("[data-uuid]")].map(row=>row.dataset.uuid),end=visible.indexOf(target.dataset.uuid);
    if(end<0)return;const start=objectRangeAnchor?visible.indexOf(objectRangeAnchor):end,from=Math.min(start<0?end:start,end),to=Math.max(start<0?end:start,end);
    selectedObjects.clear();for(const uuid of visible.slice(from,to+1))selectedObjects.add(uuid);
    objectRangeAnchor=target.dataset.uuid;const active=scene||pendingProject;selected=active?.getObjectByProperty("uuid",target.dataset.uuid)||null;
    if(gizmo)gizmo.detach();$("#selection-label").textContent=selectedObjects.size+" objects selected";drawTree();drawInspector();workspaceStore.setSelection({objectIds:[...selectedObjects],assetIds:[...selectedAssets]});
  }
  function selectAssetRange(target){
    const visible=[...assetsEl.querySelectorAll("[data-asset]")].map(row=>Number(row.dataset.asset)),end=visible.indexOf(Number(target.dataset.asset));
    if(end<0)return;const start=assetRangeAnchor===null?end:visible.indexOf(assetRangeAnchor),from=Math.min(start<0?end:start,end),to=Math.max(start<0?end:start,end);
    selectedAssets.clear();for(const index of visible.slice(from,to+1))selectedAssets.add(index);assetRangeAnchor=Number(target.dataset.asset);drawAssets();
  }
  function setMode(v){mode=v;root.querySelectorAll("[data-tool]").forEach(b=>{const active=b.dataset.tool===v;b.classList.toggle("is-active",active);b.setAttribute("aria-pressed",String(active));});if(gizmo){gizmo.setMode(v==="translate"?"translate":v==="rotate"?"rotate":"scale");if(selected&&v!=="select"&&!isObjectLocked(selected))gizmo.attach(selected);else gizmo.detach();}}
  function duplicate(){if(!selected?.parent)return;if(isObjectLocked(selected)){notify("Unlock this object or scene before editing.");return;}if(selected===demoGroup){notify("The Material Lab demo is already a complete scene group.");return;}const copy=selected.clone(true);copy.name=label(selected)+" Copy";copy.position.x+=.35;selected.parent.add(copy);select(copy);notify("Object duplicated");}
  function removeSelected(){if(!selected?.parent)return;if(isObjectLocked(selected)){notify("Unlock this object or scene before editing.");return;}if(selected===demoGroup){toggleDemo();return;}const o=selected;select(null);o.parent.remove(o);engine?.notifySceneGeometryRemoved?.();notify("Object removed");}
  async function toggleDemo(){
    if(demoGroup?.parent){
      const removing=demoGroup;
      if(selected===removing||removing.getObjectById(selected?.id))select(null);
      const { disposeMaterialLabDemo } = await import("../graphics/createMaterialLabDemo.js");
      disposeMaterialLabDemo(removing);
      demoGroup=null;
      engine?.notifySceneGeometryRemoved?.();
      if(demoRestore&&engine?.camera){
        engine.camera.position.copy(demoRestore.cameraPosition);
        if(engine.controls?.target&&demoRestore.target)engine.controls.target.copy(demoRestore.target);
        engine.camera.updateMatrixWorld();
        engine.controls?.update?.();
      }
      demoRestore=null;
      const button=root.querySelector('[data-action="demo"] span');
      if(button)button.textContent="Demo";
      drawTree();
      notify("Material Lab removed");
      return;
    }
    if(!scene||!engine){notify("Initialize a scene before adding the demo.");return;}
    const controls=engine.controls;
    const originalTarget=controls?.target?.clone?.()||new Vector3();
    const center=originalTarget.clone();
    if(engine.camera){
      const forward=originalTarget.clone().sub(engine.camera.position).normalize();
      center.addScaledVector(forward,4.5);
    }else{
      center.z-=4.5;
    }
    center.y=0;
    demoRestore={
      cameraPosition:engine.camera?.position?.clone?.()||null,
      target:controls?.target?.clone?.()||null
    };
    const { createMaterialLabDemo } = await import("../graphics/createMaterialLabDemo.js");
    demoGroup=createMaterialLabDemo();
    demoGroup.position.copy(center);
    scene.add(demoGroup);
    engine?.syncSceneGeometry?.();
    if(engine.camera&&demoRestore.cameraPosition){
      const shift=center.clone().sub(originalTarget);
      engine.camera.position.add(shift);
      controls?.target?.copy(center);
      engine.camera.lookAt(center);
      controls?.update?.();
    }
    expandedNodes.add(demoGroup.uuid);
    select(demoGroup);
    const button=root.querySelector('[data-action="demo"] span');
    if(button)button.textContent="Remove Demo";
    notify("Material Lab opened");
  }
  async function openGraphicsShowcase(){
    if(!engine||!sceneWorkspace){notify("The graphics runtime is still initializing.");return;}
    const existing=sceneWorkspace.scenes.find(document=>document.name==="Graphics Showcase");
    if(existing){switchScene(existing.id);notify("Graphics Showcase opened");return;}
    const previousBackend=activeBackend;
    notify("Preparing the separate Graphics Showcase…");
    try{
      let showcase;
      if(activeBackend==="WEBGL2"){
        const { createWebGLShowcaseScene }=await import("../graphics/WebGL/createWebGLShowcaseScene.js");
        showcase=await createWebGLShowcaseScene(engine.renderer,null,{atmosphere:true});
      }else{
        const [
          { createShowcaseScene },
          { VisibilityCullingPlugin },
          { ClusteredLightingValidationPlugin },
          { ShaderValidationPlugin },
          { AtmosphereValidationPlugin }
        ]=await Promise.all([
          import("../graphics/createShowcaseScene.js"),
          import("../graphics/WebGPU/VisibilityCullingPlugin.js"),
          import("../graphics/WebGPU/ClusteredLightingValidationPlugin.js"),
          import("../graphics/WebGPU/ShaderValidationPlugin.js"),
          import("../graphics/Environment/AtmosphereValidationPlugin.js")
        ]);
        // Restore advanced WebGPU systems on demand, in dependency order.
        // The ordinary editor launch no longer compiles dozens of WGSL
        // pipelines or generates atmospheric LUTs before the user can edit.
        for(const Plugin of [
          VisibilityCullingPlugin,
          ClusteredLightingValidationPlugin,
          ShaderValidationPlugin,
          AtmosphereValidationPlugin
        ]){
          const plugin=new Plugin();
          if(!engine.plugins.plugins.has(plugin.name))await engine.installGraphicsPlugin(plugin);
        }
        showcase=createShowcaseScene(engine.renderer,engine.atmosphereBackgroundTexture||null);
        engine.atmosphereLighting=showcase.lighting;
        engine.atmosphereRefreshEnvironment=showcase.refreshEnvironment;
        engine.updateAtmosphereLighting?.();
      }
      const doc=sceneWorkspace.addExisting(showcase.scene,"Graphics Showcase",{
        camera:showcase.camera,
        controlsFactory:showcase.controlsFactory,
        update:showcase.update?((deltaTime,elapsedTime)=>showcase.update(deltaTime,elapsedTime)):null,
        dispose:showcase.dispose
      });
      await sceneWorkspace.enableNightSky(doc.id);
      if(previousBackend==="WEBGPU"){
        const systemName="graphics-showcase-"+doc.id;
        engine.systems.add({
          name:systemName,
          phase:"animation",
          update:(_world,deltaTime,elapsedTime)=>{
            if(sceneWorkspace?.activeId===doc.id)showcase.update?.(deltaTime,elapsedTime);
          }
        });
        doc.dispose=()=>{
          engine.systems.remove(systemName);
          if(engine.atmosphereLighting===showcase.lighting){
            engine.atmosphereLighting=null;
            engine.atmosphereRefreshEnvironment=null;
          }
          showcase.dispose?.();
        };
      }
      switchScene(doc.id);
      notify("Graphics Showcase opened in a separate scene");
    }catch(error){
      logConsole("Graphics Showcase could not be initialized: "+(error?.message||error),"error");
      notify("Graphics Showcase could not be opened");
    }
  }
  async function saveProject(){const activeScene=scene||pendingProject;if(!activeScene){notify("No project scene to save.");return;}const projectName=($("#project-name").textContent||"Untitled Project").trim()||"Untitled Project";const documents=sceneWorkspace?.scenes||[{id:"main",name:activeScene.name||"Main Scene",scene:activeScene,locked:false}];const serialized=documents.map(doc=>{
      const helper=gizmo?.getHelper();
      const environment=doc.scene.children.filter(object=>object.userData?.ggeEnvironment);
      const hadHelper=!!(helper&&doc.scene===scene&&helper.parent===doc.scene);
      try{
        if(hadHelper)doc.scene.remove(helper);
        for(const object of environment)doc.scene.remove(object);
        const value=doc.scene.toJSON();
        return {id:doc.id,name:doc.name,locked:doc.locked,scene:value,camera:doc.camera?.toJSON?.()||null};
      }finally{
        for(const object of environment)if(!object.parent)doc.scene.add(object);
        if(hadHelper&&!helper.parent)doc.scene.add(helper);
      }
    });const projectDocument={format:"GGE_PROJECT",version:2,name:projectName,activeSceneId:sceneWorkspace?.activeId||documents[0].id,scenes:serialized};const data=JSON.stringify(projectDocument);try{const current=workspaceStore.getSnapshot().project;const response=current.id?await ggeApi.updateProject(current.id,{name:projectName,document:projectDocument,revision:current.revision}):await ggeApi.createProject({name:projectName,document:projectDocument});const saved=response.project;workspaceStore.setProject({id:saved.id,name:saved.name,revision:saved.revision,dirty:false});uploadPendingAssets(saved.id);logConsole("Project saved to the application server.");}catch(error){logConsole("Server save unavailable; exporting a local .gge file instead. "+error.message,"warn");}const url=URL.createObjectURL(new Blob([data],{type:"application/json"}));const a=document.createElement("a");a.href=url;a.download=(projectName.replace(/[\\:*?"<>|]/g,"_").replace(/\//g,"_")||"Untitled Project")+".gge";a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);notify("Project saved");}
  async function loadProject(file){
    try{
      const data=JSON.parse(await file.text());
      if(data.format!=="GGE_PROJECT"||(!data.scene&&!Array.isArray(data.scenes)))throw Error("Invalid GGE project file");
      if(demoGroup?.parent)toggleDemo();
      if(Array.isArray(data.scenes)&&data.scenes.length){
        const documents=data.scenes.map((entry,index)=>{
          const loadedScene=new ObjectLoader().parse(entry.scene);
          const loadedCamera=entry.camera?new ObjectLoader().parse(entry.camera):null;
          return {
            id:entry.id||"scene-"+index,
            name:entry.name||"Scene "+(index+1),
            locked:!!entry.locked,
            scene:loadedScene,
            camera:loadedCamera?.isCamera?loadedCamera:null,
            controlsFactory:loadedCamera?.isCamera?element=>createSceneOrbitControls(loadedCamera,element):null,
            update:null
          };
        });
        if(sceneWorkspace)sceneWorkspace.reset(documents,data.activeSceneId);
        else{sceneWorkspace=new SceneWorkspace(documents[0].scene);sceneWorkspace.reset(documents,data.activeSceneId);}
        clearAssets();
        for(const item of sceneWorkspace.consumeDisposeErrors?.()||[]){
          logConsole("Old scene cleanup failed ("+item.id+"): "+item.error.message,"warn");
        }
        // Environment objects are excluded from the portable project payload.
        // Recreate only environments that were enabled in the saved scene.
        // Undefined preserves compatibility with projects saved before this flag existed.
        await Promise.all(documents
          .filter(document=>document.scene.userData?.ggeNightSkyEnabled!==false)
          .map(document=>sceneWorkspace.enableNightSky(document.id)));
        pendingProject=null;
        activateSceneDocument(sceneWorkspace.active);
      }else{
        const parsed=new ObjectLoader().parse(data.scene);
        if(!scene){pendingProject=parsed;clearAssets();}
        else{
          scene.children.filter(o=>!o.isLight&&!o.isCamera&&o!==gizmo?.getHelper()).slice().forEach(o=>scene.remove(o));
          parsed.children.filter(o=>!o.isLight&&!o.isCamera).forEach(o=>scene.add(o));
          const restoreNightSky=parsed.userData?.ggeNightSkyEnabled!==false;
          scene.userData.ggeNightSkyEnabled=restoreNightSky;
          engine?.syncSceneGeometry?.();
          clearAssets();
          if(restoreNightSky&&sceneWorkspace)await sceneWorkspace.enableNightSky().catch(error=>logConsole("Night sky restoration failed: "+error.message,"warn"));
        }
      }
      $("#project-name").textContent=(data.name||file.name).replace(/\.gge$/i,"");
      workspaceStore.setProject({id:null,name:data.name||file.name.replace(/\.gge$/i,""),revision:0,dirty:false});
      select(null);drawSceneSelector();drawTree();drawProjectTree();notify("Project opened");
    }catch(error){notify("Could not open project: "+error.message);}
  }
  function queueAssetUpload(item,projectId=workspaceStore.getSnapshot().project.id){
    if(!projectId||!item.sourceFile||item.uploadPromise)return null;
    if(item.serverAssetId&&item.serverProjectId===projectId)return null;
    item.serverStatus="UPLOADING";
    drawAssets();
    item.uploadPromise=(async()=>{
      try{
        const result=await ggeApi.uploadAsset(projectId,item.sourceFile);
        item.serverAssetId=result.asset?.id||null;
        item.serverProjectId=projectId;
        item.serverJobId=result.job?.id||null;
        item.serverStatus=result.job&&["queued","running"].includes(result.job.status)?"QUEUED":result.job?.status==="failed"?"FAILED":"READY";
        item.serverError=null;
        logConsole("Uploaded "+item.name+" to background asset processing.");
      }catch(error){
        item.serverStatus="UPLOAD_FAILED";
        item.serverError=error.message;
        logConsole("Asset remains local; background upload failed for "+item.name+": "+error.message,"warn");
      }finally{
        item.uploadPromise=null;
        drawAssets();
      }
    })();
    return item.uploadPromise;
  }
  function uploadPendingAssets(projectId){
    for(const item of assets)if(item.sourceFile&&!item.serverAssetId)void queueAssetUpload(item,projectId);
  }
  async function importFiles(files){
    for(const file of files){
      const ext=file.name.split(".").pop().toLowerCase(),url=URL.createObjectURL(file),model=["glb","gltf"].includes(ext);
      const item={name:file.name,type:model?"MODEL":"TEXTURE",url,status:"READY",object:null,texture:null,locked:false,sourceFile:file,serverStatus:"LOCAL"};
      assets.push(item);
      if(model){
        try{
          const { GLTFLoader } = await import("three/addons/loaders/GLTFLoader.js");
          const gltf=await new GLTFLoader().loadAsync(url);
          const object=gltf.scene||gltf.scenes[0];
          object.name=file.name.replace(/\.[^.]+$/,"");
          if(scene){
            scene.add(object);
            engine?.syncSceneGeometry?.();
          }
          item.object=object;
        }catch(error){item.status="FAILED";item.error=error.message;logConsole("Could not import "+file.name+": "+error.message,"error");}
      }else{
        try{item.texture=await new TextureLoader().loadAsync(url);}
        catch(error){item.status="FAILED";item.error=error.message;logConsole("Could not load "+file.name+": "+error.message,"error");}
      }
      if(item.status!=="FAILED")queueAssetUpload(item);
    }
    drawAssets();drawTree();drawProjectTree();
  }
  function drawAssets(){
    const focusedIndex=assetsEl.contains(document.activeElement)?Number(document.activeElement.closest("[data-asset]")?.dataset.asset):null;
    const query=$("#asset-search").value.trim().toLowerCase();
    const filtered=assets.map((asset,index)=>({asset,index})).filter(({asset})=>!query||asset.name.toLowerCase().includes(query)||asset.type.toLowerCase().includes(query));
    $("#asset-count").textContent=assets.length+" assets";
    assetsEl.innerHTML=filtered.map(({asset,index})=>'<button class="asset-card '+(selectedAssets.has(index)?"selected":"")+'" aria-pressed="'+selectedAssets.has(index)+'" data-asset="'+index+'" data-context-asset="'+index+'"><span class="asset-thumb">'+icon(asset.type==="MODEL"?"cube":"image","asset-icon")+'</span><span class="asset-name" title="'+esc(asset.name)+'">'+esc(asset.name)+'</span><small>'+(asset.locked?icon("lock","tree-lock"):"")+(asset.type==="MODEL"?"Model":"Texture")+" · "+(asset.status==="FAILED"?"Import failed":asset.serverStatus==="UPLOADING"?"Uploading…":asset.serverStatus==="QUEUED"?"Queued for processing":asset.serverStatus==="READY"?"Cloud stored":asset.serverStatus==="UPLOAD_FAILED"?"Local · upload failed":"Local")+"</small></button>").join("")||(query?'<div class="asset-empty">No matching assets.</div>':'<div class="asset-empty">No assets yet. Use Import to add models or textures.</div>');
    if(Number.isInteger(focusedIndex))assetsEl.querySelector('[data-asset="'+focusedIndex+'"]')?.focus({preventScroll:true});
    drawProjectTree();
  }
  function drawProjectTree(){
    if(!projectTree)return;
    const query=$("#project-search").value.trim().toLowerCase();
    const hasScene=!!(scene||pendingProject);
    const sceneName=($("#project-name").textContent||"Current Scene").trim();
    const models=assets.map((asset,index)=>({asset,index})).filter(item=>item.asset.type==="MODEL"&&(!query||item.asset.name.toLowerCase().includes(query)));
    const textures=assets.map((asset,index)=>({asset,index})).filter(item=>item.asset.type==="TEXTURE"&&(!query||item.asset.name.toLowerCase().includes(query)));
    const sceneVisible=hasScene&&(!query||"current scene".includes(query)||sceneName.toLowerCase().includes(query));
    const toggle=(key,title,iconName,count)=>{
      const expanded=projectExpanded.has(key)||!!query;
      return '<button class="project-folder-toggle" data-project-toggle="'+key+'" aria-expanded="'+expanded+'">'+icon(expanded?"chevronDown":"chevronRight","project-chevron")+icon(iconName,"project-icon")+'<span>'+title+'</span><small>'+count+'</small></button>';
    };
    const group=(key,title,items,type)=>{
      if(!items.length)return "";
      const expanded=projectExpanded.has(key)||!!query;
      const rows=items.map(({asset,index})=>'<button class="project-item" aria-pressed="'+selectedAssets.has(index)+'" data-project-asset="'+index+'" data-context-asset="'+index+'">'+icon(type==="MODEL"?"cube":"image","project-icon")+'<span title="'+esc(asset.name)+'">'+esc(asset.name)+'</span>'+(asset.locked?icon("lock","tree-lock"):"")+"</button>").join("");
      return '<div class="project-subfolder">'+toggle(key,title,"folder",items.length)+(expanded?'<div class="project-folder-items">'+(rows||'<div class="project-empty">No matching files</div>')+'</div>':"")+'</div>';
    };
    const scenesExpanded=projectExpanded.has("scenes")||!!query;
    const assetsExpanded=projectExpanded.has("assets")||!!query;
    const sceneDocuments=sceneWorkspace?.scenes||[];
     const sceneRows=sceneDocuments.filter(doc=>!query||doc.name.toLowerCase().includes(query)).map(doc=>'<button class="project-item '+(doc.id===sceneWorkspace.activeId?"project-current":"") + '" aria-current="'+String(doc.id===sceneWorkspace.activeId)+'" data-scene-id="'+esc(doc.id)+'" data-context-scene="'+esc(doc.id)+'">'+icon("object","project-icon")+'<span>'+esc(doc.name)+'</span>'+(doc.locked?icon("lock","tree-lock"):"")+"</button>").join("")||(!hasScene&&!query?'<div class="project-empty">No scenes yet</div>':"");
    const assetRows=assetsExpanded?(group("models","Models",models,"MODEL")+group("textures","Textures",textures,"TEXTURE")+(!models.length&&!textures.length&&!query?'<div class="project-empty">No assets imported</div>':"")):"";
    const hasMatches=sceneDocuments.some(doc=>!query||doc.name.toLowerCase().includes(query))||models.length||textures.length;
    const empty=query&&!hasMatches?'<div class="project-empty">No matching files</div>':"";
    projectTree.innerHTML='<div class="project-root">'+icon("folder","project-icon")+'<strong>'+esc(sceneName)+'</strong></div><div class="project-section">'+toggle("scenes","Scenes", "object",sceneDocuments.length)+(scenesExpanded?sceneRows:"")+'</div><div class="project-section">'+toggle("assets","Assets","folder",assets.length)+assetRows+'</div>'+empty;
  }
  function drawSceneSelector(){
    const picker=$("#scene-select-popover"),trigger=$("#scene-select-trigger");
    if(!picker||!trigger)return;
    const documents=sceneWorkspace?.scenes||[];
    const active=sceneWorkspace?.active||null;
    const label=trigger.querySelector(".picker-label");
    if(label)label.textContent=active?.name||"No scene";
    trigger.disabled=documents.length===0;
    picker.innerHTML=documents.map(doc=>'<button type="button" role="option" data-scene-choice="'+esc(doc.id)+'" aria-selected="'+String(doc.id===sceneWorkspace.activeId)+'"><span>'+esc(doc.name)+'</span>'+(doc.locked?'<small>LOCKED</small>':"")+'</button>').join("")||'<p class="picker-empty">No scenes available</p>';
  }
  function toggleScenePicker(){
    const picker=$("#scene-select-popover"),trigger=$("#scene-select-trigger");
    if(!picker||!trigger||trigger.disabled)return;
    const open=picker.hidden;
    closePanelPicker();
    picker.hidden=!open;
    trigger.setAttribute("aria-expanded",String(open));
    if(open)picker.querySelector('[role="option"][aria-selected="true"]')?.focus({preventScroll:true});
  }
  function closeScenePicker(){
    const picker=$("#scene-select-popover"),trigger=$("#scene-select-trigger");
    if(picker)picker.hidden=true;
    trigger?.setAttribute("aria-expanded","false");
  }
  function togglePanelPicker(){
    const picker=$("#mobile-panel-popover"),trigger=$("#mobile-panel-trigger");
    if(!picker||!trigger)return;
    const open=picker.hidden;
    closeScenePicker();
    picker.hidden=!open;
    trigger.setAttribute("aria-expanded",String(open));
    if(open)picker.querySelector('[role="option"][aria-selected="true"]')?.focus({preventScroll:true});
  }
  function closePanelPicker(){
    const picker=$("#mobile-panel-popover"),trigger=$("#mobile-panel-trigger");
    if(picker)picker.hidden=true;
    trigger?.setAttribute("aria-expanded","false");
  }
  function bindGizmo(camera){
    gizmo=new TransformControls(camera,engine.renderer.domElement);
    gizmo.getHelper().traverse(object=>{object.userData.ggeEnvironment=true;});
    gizmo.addEventListener("dragging-changed",event=>{if(engine.controls)engine.controls.enabled=!event.value;});
    gizmo.addEventListener("objectChange",refreshInspectorValues);
  }
  function activateSceneDocument(doc){
    if(!doc?.scene?.isScene)return;
    const nextCamera=doc.camera||engine?.camera||null;
    const cameraChanged=!!(engine&&nextCamera&&engine.camera!==nextCamera);
    if(gizmo){
      gizmo.detach();
      const helper=gizmo.getHelper?.();
      if(helper?.parent)helper.parent.remove(helper);
      if(cameraChanged){gizmo.dispose?.();gizmo=null;}
    }
    scene=doc.scene;
    if(engine){
      const camera=nextCamera||engine.camera;
      doc.camera ||= camera;
      if(activeBackend==="WEBGL2")engine.setScene(scene,camera,{update:doc.update||null});
      else engine.setScene(scene,camera);
      doc.controlsFactory ||= element=>createSceneOrbitControls(camera,element);
      engine.setControls(doc.controlsFactory(engine.renderer.domElement));
      if(cameraChanged||!gizmo)bindGizmo(camera);
    }
    if(gizmo)scene.add(gizmo.getHelper());
    select(null);
  }
  function switchScene(id){if(!sceneWorkspace||!engine)return;const doc=sceneWorkspace.activate(id);activateSceneDocument(doc);drawSceneSelector();drawTree();drawProjectTree();}
  function createScene(){if(!sceneWorkspace||!engine){notify("The engine is still initializing.");return;}const doc=sceneWorkspace.create("New Scene");switchScene(doc.id);}
  function attachEngine(e,s,{update=null,controlsFactory=null,dispose=null}={}){
    if(gizmo){
      gizmo.detach?.();
      const previousHelper=gizmo.getHelper?.();
      if(previousHelper?.parent)previousHelper.parent.remove(previousHelper);
      gizmo.dispose?.();
      gizmo=null;
    }
    engine=e;
    const statusOverlay=$("#viewport-status-overlay");
    if(statusOverlay)statusOverlay.hidden=true;
    if(!sceneWorkspace){
      scene=s;
      sceneWorkspace=new SceneWorkspace(s,{
        camera:engine.camera,
        controlsFactory:controlsFactory||((element)=>createSceneOrbitControls(engine.camera,element)),
        update,
        dispose
      });
    }else{
      sceneWorkspace.active.camera ||= engine.camera;
      sceneWorkspace.active.controlsFactory ||= element=>createSceneOrbitControls(sceneWorkspace.active.camera,element);
      scene=sceneWorkspace.active.scene;
      const camera=sceneWorkspace.active.camera||engine.camera;
      if(scene!==s||camera!==engine.camera){
        if(activeBackend==="WEBGL2")engine.setScene(scene,camera,{update:sceneWorkspace.active.update||null});
        else engine.setScene(scene,camera);
        if(sceneWorkspace.active.controlsFactory)engine.setControls(sceneWorkspace.active.controlsFactory(engine.renderer.domElement));
      }
      // The runtime's bootstrap scene is not used when restoring an existing
      // workspace. Release its dedicated grid/axis GPU buffers immediately.
      if(scene!==s)dispose?.();
    }
    bindGizmo(engine.camera);
    scene.add(gizmo.getHelper());
    const restoredPendingProject=Boolean(pendingProject);
    const restorePendingNightSky=pendingProject?.userData?.ggeNightSkyEnabled!==false;
    if(pendingProject){scene.children.filter(o=>!o.isLight&&!o.isCamera&&o!==gizmo.getHelper()).slice().forEach(o=>scene.remove(o));pendingProject.children.filter(o=>!o.isLight&&!o.isCamera).forEach(o=>scene.add(o));scene.userData.ggeNightSkyEnabled=restorePendingNightSky;pendingProject=null;}
    for(const asset of assets)if(asset.object&&!asset.object.parent)scene.add(asset.object);
    engine?.syncSceneGeometry?.();
    if(restoredPendingProject&&restorePendingNightSky)void sceneWorkspace.enableNightSky().catch(error=>logConsole("Night sky restoration failed: "+error.message,"warn"));
    scene.traverse(o=>{if(o.children.length)expandedNodes.add(o.uuid);});
    if(mode!=="select")gizmo.setMode(mode==="translate"?"translate":mode==="rotate"?"rotate":"scale");
    if(selected&&selected.parent&&mode!=="select"&&!isObjectLocked(selected))gizmo.attach(selected);else gizmo.detach();
    drawTree();drawInspector();drawAssets();drawSceneSelector();drawProjectTree();logConsole(activeBackend+" scene ready.");
  }
  function refreshInspectorValues(){
    if(!selected)return;
    const values={"position.x":selected.position.x,"position.y":selected.position.y,"position.z":selected.position.z,"rotation.x":selected.rotation.x,"rotation.y":selected.rotation.y,"rotation.z":selected.rotation.z,"scale.x":selected.scale.x,"scale.y":selected.scale.y,"scale.z":selected.scale.z};
    for(const [key,value] of Object.entries(values)){const field=inspector.querySelector('[data-prop="'+key+'"]');if(field&&document.activeElement!==field)field.value=Number(value).toFixed(3);}
  }
  function apply(input){if(!selected)return;const key=input.dataset.prop;if(key!=="ggeLocked"&&isObjectLocked(selected)){notify("Unlock this object or scene before editing.");drawInspector();return;}if(key==="ggeLocked"){selected.userData.ggeLocked=input.checked;if(gizmo){if(!isObjectLocked(selected)&&mode!=="select")gizmo.attach(selected);else gizmo.detach();}drawTree();drawInspector();return;}if(key==="name")selected.name=input.value;else if(key==="visible"||["castShadow","receiveShadow","frustumCulled"].includes(key))selected[key]=input.checked;else if(key==="material.color"){const m=Array.isArray(selected.material)?selected.material[0]:selected.material;m?.color?.set(input.value);}else{const [group,axis]=key.split(".");const value=Number(input.value);if(!Number.isFinite(value))return;if(group==="material"){const m=Array.isArray(selected.material)?selected.material[0]:selected.material;if(m&&axis in m)m[axis]=value;}else if(selected[group]&&axis)selected[group][axis]=value;}drawTree();if(key==="name")$("#selection-label").textContent=label(selected);}
  function syncPanelControls(){
    root.querySelectorAll(".editor-panel[data-panel]").forEach(panel=>{
      const collapsed=panel.classList.contains("collapsed"),name=panel.dataset.panel,button=root.querySelector('[data-collapse="'+name+'"]');
      if(button){button.setAttribute("aria-expanded",String(!collapsed));button.setAttribute("aria-label",(collapsed?"Expand ":"Collapse ")+name);button.title=(collapsed?"Expand ":"Collapse ")+name;button.innerHTML=icon(collapsed?"plus":"minus");}
    });
  }
  function togglePanel(name){
    if(window.matchMedia("(max-width: 900px)").matches)return;
    const panel=root.querySelector('[data-panel="'+name+'"]');if(!panel)return;
    panel.classList.toggle("collapsed");
    syncPanelControls();
    saveLayout();
  }
  function saveLayout(){try{const cs=getComputedStyle(root);localStorage.setItem(LAYOUT_KEY,JSON.stringify({left:cs.getPropertyValue("--left-width").trim(),right:cs.getPropertyValue("--right-width").trim(),bottom:cs.getPropertyValue("--bottom-height").trim(),project:cs.getPropertyValue("--project-width").trim(),console:cs.getPropertyValue("--console-width").trim(),collapsed:[...root.querySelectorAll(".editor-panel.collapsed")].map(p=>p.dataset.panel)}));}catch{}}
  function restoreLayout(){try{const v=JSON.parse(localStorage.getItem(LAYOUT_KEY)||"{}");for(const [key,property] of [["left","left-width"],["right","right-width"],["bottom","bottom-height"],["project","project-width"],["console","console-width"]])if(v[key])root.style.setProperty("--"+property,v[key]);(v.collapsed||[]).forEach(n=>root.querySelector(`[data-panel="${n}"]`)?.classList.add("collapsed"));}catch{}syncPanelControls();}
  function resize(split,e){
    if(e.button!==0)return;
    e.preventDefault();
    const pointerId=e.pointerId,sx=e.clientX,sy=e.clientY,workspace=$("#editor-workspace").getBoundingClientRect(),dock=$(".bottom-dock").getBoundingClientRect();
    const left=root.querySelector(".hierarchy-panel").getBoundingClientRect().width;
    const right=root.querySelector(".inspector-panel").getBoundingClientRect().width;
    const bottom=workspace.bottom-dock.top;
    const project=root.querySelector(".project-panel").getBoundingClientRect().width;
    const consoleWidth=root.querySelector(".console-panel").getBoundingClientRect().width;
    let frame=0,last=e,active=true;
    split.classList.add("is-resizing");
    split.setPointerCapture(pointerId);
    const flush=()=>{
      const dx=last.clientX-sx,dy=last.clientY-sy;
      if(split.dataset.split==="left")root.style.setProperty("--left-width",Math.max(190,Math.min(360,left+dx))+"px");
      if(split.dataset.split==="right")root.style.setProperty("--right-width",Math.max(240,Math.min(420,right-dx))+"px");
      if(split.dataset.split==="bottom")root.style.setProperty("--bottom-height",Math.max(150,Math.min(workspace.height*.45,bottom-dy))+"px");
      if(split.dataset.split==="project")root.style.setProperty("--project-width",Math.max(160,Math.min(320,project+dx))+"px");
      if(split.dataset.split==="console")root.style.setProperty("--console-width",Math.max(210,Math.min(420,consoleWidth-dx))+"px");
    };
    const move=value=>{
      if(!active||value.pointerId!==pointerId)return;
      last=value;
      if(frame)return;
      frame=requestAnimationFrame(()=>{frame=0;if(active)flush();});
    };
    const end=value=>{
      if(!active||(value&&value.pointerId!==pointerId))return;
      active=false;
      if(frame)cancelAnimationFrame(frame);
      frame=0;
      flush();
      split.classList.remove("is-resizing");
      split.removeEventListener("pointermove",move);
      split.removeEventListener("pointerup",end);
      split.removeEventListener("pointercancel",end);
      split.removeEventListener("lostpointercapture",end);
      window.removeEventListener("blur",end);
      saveLayout();
    };
    split.addEventListener("pointermove",move);
    split.addEventListener("pointerup",end);
    split.addEventListener("pointercancel",end);
    split.addEventListener("lostpointercapture",end);
    window.addEventListener("blur",end,{once:true});
  }
  const menus={project:[["New project","new"],["Open project…","open"],["Save project","save"],["Import assets…","import"],["Open Graphics Showcase","showcase"]],edit:[["Duplicate","duplicate"],["Delete","delete"]],view:[["Toggle Hierarchy","collapse:Hierarchy"],["Toggle Project","collapse:Project"],["Toggle Inspector","collapse:Inspector"],["Toggle Assets","collapse:Asset Browser"],["Toggle Console","collapse:Console"],["Reset layout","reset"]],help:[["Keyboard shortcuts","shortcuts"]]};
  let activeMenuTrigger=null;
  function closeMenu(restoreFocus=false){
    const el=$("#menu-popover");el.hidden=true;delete el.dataset.menuName;
    root.querySelectorAll("[data-menu]").forEach(item=>item.setAttribute("aria-expanded","false"));
    const trigger=activeMenuTrigger;activeMenuTrigger=null;if(restoreFocus)trigger?.focus({preventScroll:true});
  }
  function menu(name,button){
    const el=$("#menu-popover");
    if(!el.hidden&&el.dataset.menuName===name){closeMenu(true);return;}
    closeMenu(false);activeMenuTrigger=button;
    root.querySelectorAll("[data-menu]").forEach(item=>item.setAttribute("aria-expanded",String(item===button)));
    const r=button.getBoundingClientRect();
    el.innerHTML=(menus[name]||[]).map(([t,a])=>`<button role="menuitem" data-action="${a}"><span>${t}</span><kbd>${({open:"Ctrl/⌘ O",save:"Ctrl/⌘ S",duplicate:"Ctrl/⌘ D",delete:"Del"})[a]||""}</kbd></button>`).join("");
    el.dataset.menuName=name;el.hidden=false;
    const width=el.offsetWidth,height=el.offsetHeight;
    el.style.left=Math.max(6,Math.min(r.left,window.innerWidth-width-6))+"px";
    el.style.top=Math.max(6,Math.min(r.bottom+4,window.innerHeight-height-6))+"px";
    el.querySelector("button")?.focus({preventScroll:true});
  }
  function setMobilePanel(name){
    const mainAliases={Graph:"Graph",Preview:"Preview",Scene:"Preview",Inspector:"Inspector"};
    if(mainAliases[name]){
      const mainPanel=mainAliases[name];
      workspaceStore.setWorkspace({mainPanel});
      closePanelPicker();
      if(mainPanel==="Preview"){
        engine?._handleResize?.();
        requestAnimationFrame(()=>engine?._handleResize?.());
      }
      return;
    }
    const dockAliases={"Assets Browser":"Project",Project:"Project",Assets:"Asset Browser","Asset Browser":"Asset Browser",Console:"Console"};
    const dockPanel=dockAliases[name];
    if(!dockPanel)return;
    workspaceStore.setWorkspace({dockPanel});
  }
  function setSceneFullscreen(enabled){
    const sceneFullscreen=Boolean(enabled);
    workspaceStore.setWorkspace({sceneFullscreen,...(sceneFullscreen?{mainPanel:"Preview"}:{})});
    closeScenePicker();
    closePanelPicker();
    engine?._handleResize?.();
    requestAnimationFrame(()=>engine?._handleResize?.());
  }
  function applyWorkspacePresentation(workspace){
    const mainPanels={Graph:root.querySelector(".hierarchy-panel"),Preview:viewport,Inspector:root.querySelector(".inspector-panel")};
    for(const [name,panel] of Object.entries(mainPanels))panel?.classList.toggle("mobile-active",name===workspace.mainPanel);
    root.querySelectorAll("[data-main-panel]").forEach(button=>button.setAttribute("aria-selected",String(button.dataset.mainPanel===workspace.mainPanel)));
    const dockPanels={Project:root.querySelector(".project-panel"),"Asset Browser":root.querySelector(".asset-panel"),Console:root.querySelector(".console-panel")};
    for(const [name,panel] of Object.entries(dockPanels))panel?.classList.toggle("mobile-active",name===workspace.dockPanel);
    root.querySelectorAll("[data-dock-panel]").forEach(button=>button.setAttribute("aria-selected",String(button.dataset.dockPanel===workspace.dockPanel)));
    viewport.classList.toggle("is-fullscreen",Boolean(workspace.sceneFullscreen));
    root.querySelectorAll(".scene-menu-button").forEach(button=>button.setAttribute("aria-pressed",String(Boolean(workspace.sceneFullscreen))));
  }
  workspaceStore.subscribeSelector(state=>state.workspace,applyWorkspacePresentation);
  applyWorkspacePresentation(workspaceStore.getSnapshot().workspace);
  const menuPopover=$("#menu-popover");
  function closeContextMenu(restoreFocus=false){contextMenu.hidden=true;contextTarget=null;if(restoreFocus)contextMenu._returnFocus?.focus({preventScroll:true});contextMenu._returnFocus=null;}
  function openContextMenu(target,x,y){
    contextMenu._returnFocus=root.querySelector('[data-context-object="'+target.uuid+'"],[data-context-asset="'+target.index+'"],[data-context-scene="'+target.id+'"]');
    if(target.type==="object"&&selectedObjects.size>1&&selectedObjects.has(target.uuid))target={type:"objects",uuids:[...selectedObjects]};
    if(target.type==="asset"&&selectedAssets.size>1&&selectedAssets.has(target.index))target={type:"assets",indices:[...selectedAssets]};
    contextTarget=target;
    const locked=target.type==="asset"?!!assets[target.index]?.locked:target.type==="scene"?!!sceneWorkspace?.get(target.id)?.locked:!!scene?.getObjectByProperty("uuid",target.uuid)?.userData?.ggeLocked;
    const rows=target.type==="scene"
      ? [["edit","Rename","rename"],["lock",locked?"Unlock":"Lock","lock"],["trash","Delete","delete"]]
      : target.type==="object"
        ? [["copy","Duplicate","duplicate"],["edit","Rename","rename"],["lock",locked?"Unlock":"Lock","lock"],["trash","Delete","delete"]]
        : target.type==="objects"
          ? [["copy","Duplicate "+target.uuids.length+" objects","duplicate"],["lock","Lock selected","lock"],["trash","Delete "+target.uuids.length+" objects","delete"]]
          : target.type==="assets"
            ? [["lock","Lock / unlock selected","lock"],["trash","Delete "+target.indices.length+" assets","delete"]]
            : [["lock",locked?"Unlock":"Lock","lock"],["trash","Delete","delete"]];
    contextMenu.innerHTML=rows.map(([glyph,label,action],index)=>`${index===rows.length-1?'<div class="context-menu-divider" role="separator"></div>':""}<button role="menuitem" data-context-action="${action}"${action==="delete"?' class="danger"':""}>${icon(glyph)}<span>${label}</span></button>`).join("");
    contextMenu.hidden=false;
    const width=contextMenu.offsetWidth||196,height=contextMenu.offsetHeight||120;
    contextMenu.style.left=Math.max(8,Math.min(x,window.innerWidth-width-8))+"px";
    contextMenu.style.top=Math.max(8,Math.min(y,window.innerHeight-height-8))+"px";
    contextMenu.querySelector("button")?.focus({preventScroll:true});
  }
  function visitMaterialTextures(value, callback, seen=new WeakSet()){
    if(!value||typeof value!=="object"||seen.has(value))return;
    seen.add(value);
    if(value.isTexture){callback(value);return;}
    if(Array.isArray(value)){for(const item of value)visitMaterialTextures(item,callback,seen);return;}
    if(Object.getPrototypeOf(value)===Object.prototype){
      for(const item of Object.values(value))visitMaterialTextures(item,callback,seen);
    }
  }
  function collectLiveResources(excludedAsset=null){
    const resources={geometries:new Set(),materials:new Set(),textures:new Set()};
    const addRoot=root=>root?.traverse?.(object=>{
      if(object.geometry)resources.geometries.add(object.geometry);
      const materials=Array.isArray(object.material)?object.material:[object.material];
      for(const material of materials){
        if(!material)continue;
        resources.materials.add(material);
        visitMaterialTextures(Object.values(material),texture=>resources.textures.add(texture));
      }
    });
    for(const document of sceneWorkspace?.scenes||[])addRoot(document.scene);
    addRoot(pendingProject);
    for(const asset of assets){
      if(asset===excludedAsset)continue;
      addRoot(asset.object);
      if(asset.texture)resources.textures.add(asset.texture);
    }
    return resources;
  }
  function releaseAssetResources(item){
    if(!item)return;
    if(item.object?.parent)item.object.parent.remove(item.object);
    if(item.texture){
      const clearTextureMap=root=>root?.traverse?.(object=>{
        const materials=Array.isArray(object.material)?object.material:[object.material];
        for(const material of materials)if(material?.map===item.texture){
          material.map=null;
          material.needsUpdate=true;
        }
      });
      for(const document of sceneWorkspace?.scenes||[])clearTextureMap(document.scene);
      clearTextureMap(pendingProject);
    }
    const live=collectLiveResources(item);
    const disposedGeometries=new Set(),disposedMaterials=new Set(),disposedTextures=new Set();
    item.object?.traverse?.(object=>{
      const geometry=object.geometry;
      if(geometry&&!live.geometries.has(geometry)&&!disposedGeometries.has(geometry)){
        geometry.dispose();disposedGeometries.add(geometry);
      }
      const materials=Array.isArray(object.material)?object.material:[object.material];
      for(const material of materials){
        if(!material)continue;
        visitMaterialTextures(Object.values(material),texture=>{
          if(!live.textures.has(texture)&&!disposedTextures.has(texture)){
            texture.dispose();disposedTextures.add(texture);
          }
        });
        if(!live.materials.has(material)&&!disposedMaterials.has(material)){
          material.dispose();disposedMaterials.add(material);
        }
      }
    });
    if(item.texture&&!live.textures.has(item.texture)&&!disposedTextures.has(item.texture)){
      item.texture.dispose();disposedTextures.add(item.texture);
    }
    if(item.url&&typeof globalThis.URL?.revokeObjectURL==="function")globalThis.URL.revokeObjectURL(item.url);
    item.object=null;item.texture=null;item.url=null;
    engine?.syncSceneGeometry?.();
  }
  function clearAssets(){
    for(const item of assets.slice())releaseAssetResources(item);
    assets.length=0;
    selectedAssets.clear();
    assetRangeAnchor=null;
  }

  function deleteAsset(index){
    const item=assets[index];if(!item)return;
    if(item.locked){notify("Unlock this asset before deleting it.");return;}
    releaseAssetResources(item);
    assets.splice(index,1);
    selectedAssets.delete(index);
    const adjusted=[...selectedAssets].map(value=>value>index?value-1:value);
    selectedAssets.clear();adjusted.forEach(value=>selectedAssets.add(value));
    if(assetRangeAnchor!==null){if(assetRangeAnchor===index)assetRangeAnchor=null;else if(assetRangeAnchor>index)assetRangeAnchor--;}
    drawAssets();drawProjectTree();drawTree();notify("Asset deleted");
  }
  function toggleAssetLock(index){
    const item=assets[index];if(!item)return;
    item.locked=!item.locked;if(item.object)item.object.userData.ggeLocked=item.locked;
    drawAssets();drawProjectTree();drawTree();notify(item.locked?"Asset locked":"Asset unlocked");
  }
  function removeScene(id){
    if(!sceneWorkspace)return;
    try{
      const document=sceneWorkspace.get(id);if(document?.locked)throw new Error("Unlock this scene before deleting it.");
      const result=sceneWorkspace.remove(id);
      if(result.removed.scene===scene)activateSceneDocument(result.active);
      sceneWorkspace.disposeRemoved(result.removed);
      drawSceneSelector();drawProjectTree();drawTree();notify("Scene removed");
    }catch(error){notify(error.message);}
  }
  function renameScene(id){
    const doc=sceneWorkspace?.get(id);if(!doc||doc.locked){notify("Unlock this scene before renaming it.");return;}
    const next=window.prompt("Scene name",doc.name);if(next===null)return;
    try{sceneWorkspace.rename(id,next);drawSceneSelector();drawProjectTree();notify("Scene renamed");}
    catch(error){notify(error.message);}
  }
  function toggleSceneLock(id){
    const doc=sceneWorkspace?.get(id);if(!doc)return;
    sceneWorkspace.setLocked(id,!doc.locked);drawSceneSelector();drawProjectTree();
    if(doc.id===sceneWorkspace.activeId){if(gizmo)gizmo.detach();select(selected);}
    notify(doc.locked?"Scene locked":"Scene unlocked");
  }
  function handleContextAction(action){
    const target=contextTarget;closeContextMenu();if(!target)return;
    if(target.type==="asset"){if(action==="lock")toggleAssetLock(target.index);else if(action==="delete")deleteAsset(target.index);return;}
    if(target.type==="assets"){
      if(action==="lock"){const shouldLock=target.indices.some(index=>!assets[index]?.locked);for(const index of target.indices){const item=assets[index];if(item)item.locked=shouldLock;if(item?.object)item.object.userData.ggeLocked=shouldLock;}drawAssets();drawProjectTree();drawTree();notify(shouldLock?"Assets locked":"Assets unlocked");}
      else if(action==="delete"){for(const index of [...target.indices].sort((a,b)=>b-a))deleteAsset(index);selectedAssets.clear();drawAssets();}
      return;
    }
    if(target.type==="objects"){
      const objects=target.uuids.map(uuid=>scene?.getObjectByProperty("uuid",uuid)).filter(Boolean);
      if(action==="lock"){const shouldLock=!objects.every(object=>object.userData?.ggeLocked);for(const object of objects)object.userData.ggeLocked=shouldLock;select(selected);notify(shouldLock?"Objects locked":"Objects unlocked");}
      else if(action==="duplicate"){for(const object of objects){if(isObjectLocked(object)||!object.parent)continue;const copy=object.clone(true);copy.name=label(object)+" Copy";copy.position.x+=.35;object.parent.add(copy);}drawTree();notify("Objects duplicated");}
      else if(action==="delete"){let removed=0;for(const object of objects){if(isObjectLocked(object)||!object.parent||object===demoGroup)continue;object.parent.remove(object);removed++;}select(null);notify(removed+" objects deleted");}
      return;
    }
    if(target.type==="scene"){if(action==="lock")toggleSceneLock(target.id);else if(action==="delete")removeScene(target.id);else if(action==="rename")renameScene(target.id);return;}
    if(target.type==="object"){
      const object=scene?.getObjectByProperty("uuid",target.uuid);if(!object)return;
      if(action==="lock"){object.userData.ggeLocked=!object.userData.ggeLocked;if(selected===object)select(object);else drawTree();notify(object.userData.ggeLocked?"Object locked":"Object unlocked");}
      else if(action==="duplicate"){select(object);duplicate();}
      else if(action==="rename"){if(isObjectLocked(object)){notify("Unlock this object or scene before editing.");return;}const next=window.prompt("Object name",label(object));if(next!==null&&next.trim()){object.name=next.trim();if(selected===object)drawInspector();drawTree();notify("Object renamed");}}
      else if(action==="delete"){select(object);removeSelected();}
    }
  }
  root.addEventListener("pointerdown",event=>{
    const target=event.target.closest("[data-context-asset],[data-context-object],[data-context-scene]");
    if(!target||event.button!==0||event.isPrimary===false)return;
    clearTimeout(longPressTimer);
    const type=target.dataset.contextAsset!==undefined?"asset":target.dataset.contextObject!==undefined?"object":"scene";
    const descriptor=type==="asset"?{type,index:Number(target.dataset.contextAsset)}:type==="object"?{type,uuid:target.dataset.contextObject}:{type,id:target.dataset.contextScene};
    longPressOrigin={x:event.clientX,y:event.clientY,target,pointerId:event.pointerId};
    longPressTimer=setTimeout(()=>{
      if(!longPressOrigin||longPressOrigin.pointerId!==event.pointerId)return;
      suppressClickUntil=Date.now()+900;suppressClickTarget=target;
      openContextMenu(descriptor,event.clientX,event.clientY);
    },520);
  },{passive:true});
  const cancelLongPress=event=>{
    if(event&&longPressOrigin&&event.pointerId!==longPressOrigin.pointerId)return;
    clearTimeout(longPressTimer);longPressTimer=0;longPressOrigin=null;
  };
  root.addEventListener("pointermove",event=>{if(!longPressOrigin||event.pointerId!==longPressOrigin.pointerId)return;const distance=Math.hypot(event.clientX-longPressOrigin.x,event.clientY-longPressOrigin.y);if(distance>10)cancelLongPress(event);},{passive:true});
  window.addEventListener("pointerup",cancelLongPress,{passive:true});
  window.addEventListener("pointercancel",cancelLongPress,{passive:true});
  root.addEventListener("pointerleave",cancelLongPress,{passive:true});
  root.addEventListener("contextmenu",event=>{
    const target=event.target.closest("[data-context-asset],[data-context-object],[data-context-scene]");
    if(!target)return;event.preventDefault();
    const type=target.dataset.contextAsset!==undefined?"asset":target.dataset.contextObject!==undefined?"object":"scene";
    const descriptor=type==="asset"?{type,index:Number(target.dataset.contextAsset)}:type==="object"?{type,uuid:target.dataset.contextObject}:{type,id:target.dataset.contextScene};
    openContextMenu(descriptor,event.clientX,event.clientY);
  });
  document.addEventListener("pointerdown",e=>{
    if(!contextMenu.hidden&&!e.target.closest("#editor-context-menu"))closeContextMenu();
    if(!e.target.closest("#scene-picker")&&!e.target.closest("#scene-select-popover"))closeScenePicker();
    if(!e.target.closest("#mobile-panel-picker")&&!e.target.closest("#mobile-panel-popover"))closePanelPicker();

    if(menuPopover.hidden)return;
    if(e.target.closest("#menu-popover")||e.target.closest("[data-menu]"))return;
    closeMenu(false);
  },true);
  root.addEventListener("click",e=>{
    const scenePickerTrigger=e.target.closest("#scene-select-trigger");
    if(scenePickerTrigger){toggleScenePicker();return;}
    const sceneChoice=e.target.closest("[data-scene-choice]");
    if(sceneChoice){switchScene(sceneChoice.dataset.sceneChoice);closeScenePicker();$("#scene-select-trigger").focus({preventScroll:true});return;}
    const panelPickerTrigger=e.target.closest("#mobile-panel-trigger");
    if(panelPickerTrigger){togglePanelPicker();return;}
    const panelOption=e.target.closest("[data-panel-option]");
    if(panelOption){setMobilePanel(panelOption.dataset.panelOption);$("#mobile-panel-trigger").focus({preventScroll:true});return;}
    const mainPanelButton=e.target.closest("[data-main-panel]");
    if(mainPanelButton){setMobilePanel(mainPanelButton.dataset.mainPanel);return;}
    const dockPanelButton=e.target.closest("[data-dock-panel]");
    if(dockPanelButton){setMobilePanel(dockPanelButton.dataset.dockPanel);return;}
    const contextAction=e.target.closest("[data-context-action]");if(contextAction){handleContextAction(contextAction.dataset.contextAction);return;}
    if(Date.now()<suppressClickUntil&&suppressClickTarget&&e.target.closest("[data-context-asset],[data-context-object],[data-context-scene]")===suppressClickTarget){e.preventDefault();e.stopPropagation();suppressClickTarget=null;return;}
    if(!contextMenu.hidden&&!e.target.closest("#editor-context-menu"))closeContextMenu();
    const menuButton=e.target.closest("[data-menu]");
    if(menuButton){menu(menuButton.dataset.menu,menuButton);return;}
    const tool=e.target.closest("[data-tool]");
    if(tool){setMode(tool.dataset.tool);return;}
    const collapse=e.target.closest("[data-collapse]");
    if(collapse){togglePanel(collapse.dataset.collapse);return;}
    const expander=e.target.closest("[data-expand]");
    if(expander){const id=expander.dataset.expand;if(expandedNodes.has(id))expandedNodes.delete(id);else expandedNodes.add(id);drawTree();return;}
    const row=e.target.closest("[data-uuid]");
    const activeScene=scene||pendingProject;
    if(row&&activeScene){const object=activeScene.getObjectByProperty("uuid",row.dataset.uuid);if(e.shiftKey)selectObjectRange(row);else if(e.ctrlKey||e.metaKey){select(object,{toggle:true});objectRangeAnchor=row.dataset.uuid;}else{select(object);objectRangeAnchor=row.dataset.uuid;}return;}
    const sceneItem=e.target.closest("[data-scene-id]");if(sceneItem){switchScene(sceneItem.dataset.sceneId);return;}
    const action=e.target.closest("[data-action]");
    if(action){
      const name=action.dataset.action;closeMenu(true);
      if(name==="save")saveProject();
      else if(name==="create-scene")createScene();
      else if(name==="scene-options"){const active=sceneWorkspace?.active;if(active){const rect=action.getBoundingClientRect();openContextMenu({type:"scene",id:active.id},rect.left,rect.bottom+4);}}
      else if(name==="open-project"||name==="open")$("#project-input").click();
      else if(name==="import"||name==="import-asset")$("#asset-input").click();
      else if(name==="duplicate")duplicate();
      else if(name==="delete")removeSelected();
      else if(name==="clear-console")$("#console-output").replaceChildren();
      else if(name==="create-group"){const activeScene=scene||pendingProject;if(!activeScene){notify("No scene loaded.");return;}if(sceneWorkspace?.active?.locked){notify("Unlock this scene before editing.");return;}const group=new Group();group.name="New Group";(selected?.isGroup?selected:activeScene).add(group);expandedNodes.add(group.uuid);select(group);}
      else if(name==="frame"&&selected&&engine?.controls){engine.controls.target.copy(selected.getWorldPosition(new Vector3()));engine.controls.update();}
      else if(name==="toggle-scene-fullscreen")setSceneFullscreen(!viewport.classList.contains("is-fullscreen"));
      else if(name==="exit-scene-fullscreen")setSceneFullscreen(false);
      else if(name==="demo")void toggleDemo();
      else if(name==="showcase")void openGraphicsShowcase();
      else if(name.startsWith("collapse:"))togglePanel(name.slice(9));
      else if(name==="new"){if(demoGroup?.parent)toggleDemo();const fresh=createDefaultEditorScene({name:"Main Scene"});const id=globalThis.crypto?.randomUUID?.()||"main-"+Date.now().toString(36);const document={id,name:"Main Scene",scene:fresh.scene,camera:fresh.camera,controlsFactory:fresh.controlsFactory,dispose:fresh.dispose,locked:false};const oldPending=pendingProject;pendingProject=null;if(sceneWorkspace){sceneWorkspace.reset([document],id);for(const item of sceneWorkspace.consumeDisposeErrors())logConsole("Old scene cleanup failed ("+item.id+"): "+item.error.message,"warn");}else sceneWorkspace=new SceneWorkspace(fresh.scene,{id,name:"Main Scene",camera:fresh.camera,controlsFactory:fresh.controlsFactory,dispose:fresh.dispose});if(oldPending)oldPending.traverse?.(object=>{object.geometry?.dispose?.();const materials=Array.isArray(object.material)?object.material:[object.material];for(const material of materials)material?.dispose?.();});clearAssets();activateSceneDocument(sceneWorkspace.active);$("#project-name").textContent="Untitled Project";drawAssets();drawSceneSelector();drawTree();drawProjectTree();notify("New project created");}
      else if(name==="reset"){for(const property of ["--left-width","--right-width","--bottom-height","--project-width","--console-width"])root.style.removeProperty(property);root.querySelectorAll(".editor-panel").forEach(p=>p.classList.remove("collapsed"));syncPanelControls();try{localStorage.removeItem(LAYOUT_KEY);}catch{}}
      else if(name==="shortcuts")notify("Q / W / E / R: tools · Ctrl / Cmd + S: Save · Ctrl / Cmd + D: Duplicate · Long press: item actions");
      return;
    }
    const projectToggle=e.target.closest("[data-project-toggle]");
    if(projectToggle){const key=projectToggle.dataset.projectToggle;if(projectExpanded.has(key))projectExpanded.delete(key);else projectExpanded.add(key);drawProjectTree();return;}
    const assetButton=e.target.closest("[data-asset], [data-project-asset]");
    if(assetButton){
      const index=Number(assetButton.dataset.asset??assetButton.dataset.projectAsset);
      const item=assets[index];
      if(assetButton.dataset.projectAsset!==undefined){selectedAssets.clear();selectedAssets.add(index);assetRangeAnchor=index;drawAssets();drawProjectTree();}
      if(assetButton.dataset.asset!==undefined){if(e.shiftKey)selectAssetRange(assetButton);else if(e.ctrlKey||e.metaKey){if(selectedAssets.has(index))selectedAssets.delete(index);else selectedAssets.add(index);assetRangeAnchor=index;drawAssets();}else{selectedAssets.clear();selectedAssets.add(index);assetRangeAnchor=index;drawAssets();}}
      if(item?.object)select(item.object);
      else if(item?.texture&&selected?.material&&!item.locked&&!isObjectLocked(selected)){const materials=Array.isArray(selected.material)?selected.material:[selected.material];for(const material of materials){material.map=item.texture;material.needsUpdate=true;}notify("Texture assigned");}
    }
  },true);
  root.addEventListener("change",e=>{if(e.target.matches("[data-prop]"))apply(e.target);});
  $("#hierarchy-search").addEventListener("input",drawTree);
  $("#asset-search").addEventListener("input",drawAssets);
  $("#project-search").addEventListener("input",drawProjectTree);
  $("#inspector-search").addEventListener("input",filterInspector);
  root.addEventListener("keydown",e=>{const item=e.target.closest("#editor-context-menu button, #menu-popover button, #scene-select-popover [role=option], #mobile-panel-popover [role=option]");if(item&&["ArrowDown","ArrowUp","Home","End"].includes(e.key)){e.preventDefault();const buttons=[...item.parentElement.querySelectorAll("button:not(:disabled)")],i=buttons.indexOf(item),next=e.key==="Home"?0:e.key==="End"?buttons.length-1:(i+(e.key==="ArrowDown"?1:-1)+buttons.length)%buttons.length;buttons[next]?.focus();return;}if(e.key==="Escape"&&!$("#scene-select-popover").hidden){closeScenePicker();$("#scene-select-trigger").focus({preventScroll:true});return;}if(e.key==="Escape"&&!$("#mobile-panel-popover").hidden){closePanelPicker();$("#mobile-panel-trigger").focus({preventScroll:true});return;}if(e.key==="Escape"&&viewport.classList.contains("is-fullscreen")){setSceneFullscreen(false);return;}if(e.key==="Escape"&&!contextMenu.hidden){closeContextMenu(true);return;}if(e.key==="Escape"&&!menuPopover.hidden){closeMenu(true);return;}if(["INPUT","TEXTAREA"].includes(e.target.tagName))return;
    const treeRow=e.target.closest(".tree-row"),assetCard=e.target.closest(".asset-card");
    if((e.key==="ArrowDown"||e.key==="ArrowUp")&&(treeRow||assetCard)){
      const list=treeRow?hierarchy:assetsEl,selector=treeRow?"[data-uuid]":"[data-asset]",items=[...list.querySelectorAll(selector)],current=items.indexOf(treeRow||assetCard),next=items[Math.max(0,Math.min(items.length-1,current+(e.key==="ArrowDown"?1:-1)))];
      if(next){e.preventDefault();next.focus();if(e.shiftKey){if(treeRow)selectObjectRange(next);else selectAssetRange(next);}else if(treeRow){select((scene||pendingProject)?.getObjectByProperty("uuid",next.dataset.uuid));objectRangeAnchor=next.dataset.uuid;}else{selectedAssets.clear();selectedAssets.add(Number(next.dataset.asset));assetRangeAnchor=Number(next.dataset.asset);drawAssets();}}
      return;
    }
    if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="a"&&e.target.closest("#hierarchy-tree, #asset-grid")){
      e.preventDefault();
      if(e.target.closest("#hierarchy-tree")){const rows=[...hierarchy.querySelectorAll("[data-uuid]")];selectedObjects.clear();rows.forEach(row=>selectedObjects.add(row.dataset.uuid));selected=rows.length?(scene||pendingProject)?.getObjectByProperty("uuid",rows[rows.length-1].dataset.uuid)||null:null;objectRangeAnchor=rows[0]?.dataset.uuid||null;if(gizmo)gizmo.detach();$("#selection-label").textContent=selectedObjects.size+" objects selected";drawTree();drawInspector();}
      else{selectedAssets.clear();assetsEl.querySelectorAll("[data-asset]").forEach(row=>selectedAssets.add(Number(row.dataset.asset)));assetRangeAnchor=[...selectedAssets][0]??null;drawAssets();}
      return;
    }
    if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="s"){e.preventDefault();saveProject();}else if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="d"){e.preventDefault();duplicate();}else if(["q","w","e","r"].includes(e.key.toLowerCase()))setMode(({q:"select",w:"translate",e:"rotate",r:"scale"})[e.key.toLowerCase()]);else if(e.key==="Delete"||e.key==="Backspace")removeSelected();else if(e.key.toLowerCase()==="f"&&selected&&engine?.controls){engine.controls.target.copy(selected.getWorldPosition(new Vector3()));engine.controls.update();}});
  $("#asset-input").addEventListener("change",e=>{void importFiles([...e.target.files]);e.target.value="";});$("#project-input").addEventListener("change",e=>{if(e.target.files[0])void loadProject(e.target.files[0]);e.target.value="";});
  const raycaster=new Raycaster(),pointer=new Vector2();let pointerStart=null;viewport.addEventListener("pointerdown",e=>{pointerStart={x:e.clientX,y:e.clientY};});viewport.addEventListener("pointerup",e=>{if(!pointerStart||!engine||!scene||!engine.renderer?.domElement)return;const moved=Math.hypot(e.clientX-pointerStart.x,e.clientY-pointerStart.y);pointerStart=null;if(moved>5||gizmo?.dragging)return;const rect=engine.renderer.domElement.getBoundingClientRect();pointer.set(((e.clientX-rect.left)/rect.width)*2-1,-((e.clientY-rect.top)/rect.height)*2+1);raycaster.setFromCamera(pointer,engine.camera);const hits=raycaster.intersectObjects(scene.children.filter(isPickable),true);const hit=hits.find(item=>isPickable(item.object));select(hit?.object||null);});viewport.addEventListener("dragover",e=>{e.preventDefault();viewport.classList.add("drop-target");});viewport.addEventListener("dragleave",()=>viewport.classList.remove("drop-target"));viewport.addEventListener("drop",e=>{e.preventDefault();viewport.classList.remove("drop-target");void importFiles([...e.dataTransfer.files]);});assetsEl.addEventListener("dragover",e=>e.preventDefault());assetsEl.addEventListener("drop",e=>{e.preventDefault();void importFiles([...e.dataTransfer.files]);});
  root.querySelectorAll("[data-split]").forEach(split=>{
    split.addEventListener("pointerdown",event=>resize(split,event));
    split.addEventListener("keydown",event=>{
      const horizontal=split.dataset.split==="bottom";
      const negative=horizontal?event.key==="ArrowUp":event.key==="ArrowLeft";
      const positive=horizontal?event.key==="ArrowDown":event.key==="ArrowRight";
      if(!negative&&!positive)return;
      event.preventDefault();
      const direction=negative?-1:1,step=event.shiftKey?32:12;
      const workspace=$("#editor-workspace").getBoundingClientRect();
      const dock=$(".bottom-dock").getBoundingClientRect();
      if(split.dataset.split==="left"){
        const current=root.querySelector(".hierarchy-panel").getBoundingClientRect().width;
        root.style.setProperty("--left-width",Math.max(190,Math.min(360,current+direction*step))+"px");
      }else if(split.dataset.split==="right"){
        const current=root.querySelector(".inspector-panel").getBoundingClientRect().width;
        root.style.setProperty("--right-width",Math.max(240,Math.min(420,current-direction*step))+"px");
      }else if(split.dataset.split==="bottom"){
        const current=workspace.bottom-dock.top;
        root.style.setProperty("--bottom-height",Math.max(150,Math.min(workspace.height*.45,current-direction*step))+"px");
      }else if(split.dataset.split==="project"){
        const current=root.querySelector(".project-panel").getBoundingClientRect().width;
        root.style.setProperty("--project-width",Math.max(160,Math.min(320,current+direction*step))+"px");
      }else if(split.dataset.split==="console"){
        const current=root.querySelector(".console-panel").getBoundingClientRect().width;
        root.style.setProperty("--console-width",Math.max(210,Math.min(420,current-direction*step))+"px");
      }
      saveLayout();
    });
  });restoreLayout();drawTree();drawAssets();drawProjectTree();drawInspector();drawSceneSelector();setMobilePanel(window.matchMedia("(max-width: 900px)").matches?"Preview":"Graph");setMobilePanel("Project");logConsole("Editor ready.");
  return {
    viewport,
    attachEngine,
    setBackend(name) {
      activeBackend = name === "WEBGL2" ? "WEBGL2" : "WEBGPU";
      status.textContent = activeBackend + " INITIALIZING";
      dot.dataset.state = "busy";
    },
    setStatus(message,state="busy") {
      status.textContent=message;
      dot.dataset.state=state==="error"?"error":state==="ready"||message.includes("READY")?"ready":"busy";
    },
    onFrame(backend, stats) {
      if (stats?.frame !== 1) return;
      const draws = Number(stats.drawCalls);
      if (Number.isFinite(draws) && draws === 0) {
        this.showError(new Error(backend + " completed its first frame without issuing a draw call."));
        return;
      }
      status.textContent = backend + " READY";
      dot.dataset.state = "ready";
      const detail = Number.isFinite(draws)
        ? draws + " draw calls, " + Number(stats.triangles || 0).toLocaleString() + " triangles"
        : "frame submitted";
      logConsole("First " + backend + " frame verified: " + detail + ".");
    },
    log(message,level="info") { logConsole(message,level); },
    showError(error) {
      const detail=error instanceof Error?error.message:String(error);
      if(!scene&&!pendingProject){pendingProject=new Group();pendingProject.name="Scene";for(const asset of assets)if(asset.object&&!asset.object.parent)pendingProject.add(asset.object);}
      status.textContent=activeBackend+" UNAVAILABLE";
      dot.dataset.state="error";
      const overlay=$("#viewport-status-overlay"),detailNode=$("#viewport-status-detail");
      if(detailNode)detailNode.textContent=detail;
      if(overlay)overlay.hidden=false;
      drawTree();drawProjectTree();logConsole(detail,"error");
    },
    setCapabilities(capabilities) {
      const overlay=$("#viewport-status-overlay");if(overlay)overlay.hidden=true;
      status.textContent=activeBackend+" INITIALIZED";
      dot.dataset.state="busy";
      if(capabilities?.api){
        logConsole("Active graphics API: "+capabilities.api);
        if(capabilities.isWebGL2===true)logConsole("Verified WebGL 2 context.");
      }
    }
  };
}
