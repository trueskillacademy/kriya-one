import{a as E,b as g,c as w,d as z,e as v,f as D,g as $,h as F,i as M,j,k as G,l as I,m as U,n as _,s as K,t as q,u as H,v as Y}from"./U54NRVL2.js";import"./IP32LJR5.js";import"./RHALKP4H.js";import"./NSPPK7W6.js";import"./U5YOPDVN.js";import"./YEOP34HQ.js";import"./474C44DK.js";import"./57GBK7JX.js";import"./UR26SD6S.js";import"./PBIJMI26.js";import"./DAHXTKHC.js";import"./EXRX5JVK.js";import"./5NIEIW5N.js";import"./DRFX7TJ4.js";import"./MUKL3WUU.js";import"./5UGP6TND.js";import"./BRCJI6ZE.js";import"./B7MZ43VG.js";import"./UC7XIL4B.js";import"./BUQFVV62.js";import"./O3Y6374J.js";import{g as S,i as b,k as N,l as x,o as L}from"./Y7QWONCA.js";import"./PTNQ6PNH.js";import"./6EYUULWJ.js";import"./R3S24UN4.js";import"./WTQ3RKK6.js";import"./7RGBMJLA.js";import"./KJM4IYMK.js";import"./B6LLMZPT.js";import"./4GV2AGQD.js";import"./W6QK4MU5.js";import"./5PGFNYCC.js";import"./ENMIENNU.js";import{a as y}from"./JEHN3IFY.js";import"./7HGMCL2U.js";import"./RVD4IDIC.js";import{b as s,f as l}from"./5C7XULRA.js";import"./4LBHXTQ5.js";import{d as O}from"./VLHGUYIN.js";import"./KRM4QATO.js";import"./HWGFJOG4.js";import"./PFGR5Z5D.js";import"./4UYP6LSP.js";import"./CD6FD27Z.js";import"./GTXINLME.js";function W(e){let t=new Map;for(let u of e)if(!u.contextual)for(let a of u.groups)for(let o of a.commands)o.addable&&!t.has(o.id)&&t.set(o.id,o);return[...t.values()].sort((u,a)=>u.label.localeCompare(a.label))}function te(e,t,u="en"){let a=new Map(e.map(n=>[n.key,n])),o=new Map(e.flatMap(n=>n.groups.map(r=>[r.key,r]))),i=new Map(W(e).map(n=>[n.id,n])),d=(n,r)=>F(t.names,n)??r??_(n,u),h=n=>{let r=o.get(n),f=F(t.commands,n),C=new Map((r?.commands??[]).map(c=>[c.id,c])),ee=r?M([...C.keys()],f?.filter(c=>C.has(c))).map(c=>C.get(c)):(f??[]).flatMap(c=>i.get(c)??[]);return{key:n,label:d(n,r?.label),custom:z(n),commands:ee}},R=G(e.map(({key:n,groups:r,contextual:f})=>({key:n,groups:r.map(C=>C.key),...f?{contextual:f}:{}})),t),X=j(R.map(({key:n})=>n).filter(n=>!a.get(n)?.contextual),t);return R.map(({key:n,groups:r})=>({key:n,label:d(n,a.get(n)?.label),custom:w(n),contextual:a.get(n)?.contextual===!0,hidden:X.has(n),groups:r.map(h)}))}var ue={"Choose the tabs, groups and commands the ribbon shows, and their order.":["Choisissez les onglets, groupes et commandes affich\xE9s par le ruban, ainsi que leur ordre.","W\xE4hlen Sie die Registerkarten, Gruppen und Befehle des Men\xFCbands und ihre Reihenfolge aus.","Elija las pesta\xF1as, los grupos y los comandos que muestra la cinta y su orden.","\u9009\u62E9\u529F\u80FD\u533A\u663E\u793A\u7684\u9009\u9879\u5361\u3001\u7EC4\u548C\u547D\u4EE4\u53CA\u5176\u987A\u5E8F\u3002","\u30EA\u30DC\u30F3\u306B\u8868\u793A\u3059\u308B\u30BF\u30D6\u3001\u30B0\u30EB\u30FC\u30D7\u3001\u30B3\u30DE\u30F3\u30C9\u3068\u305D\u306E\u9806\u5E8F\u3092\u9078\u629E\u3057\u307E\u3059\u3002","\uB9AC\uBCF8 \uBA54\uB274\uC5D0 \uD45C\uC2DC\uD560 \uD0ED, \uADF8\uB8F9, \uBA85\uB839\uACFC \uC21C\uC11C\uB97C \uC120\uD0DD\uD569\uB2C8\uB2E4."],"Choose the tabs the ribbon shows, their names and their order.":["Choisissez les onglets affich\xE9s par le ruban, leur nom et leur ordre.","W\xE4hlen Sie die Registerkarten des Men\xFCbands, ihre Namen und ihre Reihenfolge aus.","Elija las pesta\xF1as que muestra la cinta, sus nombres y su orden.","\u9009\u62E9\u529F\u80FD\u533A\u663E\u793A\u7684\u9009\u9879\u5361\u3001\u5176\u540D\u79F0\u548C\u987A\u5E8F\u3002","\u30EA\u30DC\u30F3\u306B\u8868\u793A\u3059\u308B\u30BF\u30D6\u3068\u305D\u306E\u540D\u524D\u3001\u9806\u5E8F\u3092\u9078\u629E\u3057\u307E\u3059\u3002","\uB9AC\uBCF8 \uBA54\uB274\uC5D0 \uD45C\uC2DC\uD560 \uD0ED, \uC774\uB984, \uC21C\uC11C\uB97C \uC120\uD0DD\uD569\uB2C8\uB2E4."],...U,"New Group in {name}":["Nouveau groupe dans {name}","Neue Gruppe in {name}","Nuevo grupo en {name}","\u5728\u201C{name}\u201D\u4E2D\u65B0\u5EFA\u7EC4","{name} \u306B\u65B0\u3057\u3044\u30B0\u30EB\u30FC\u30D7","{name}\uC5D0 \uC0C8 \uADF8\uB8F9"],"Import layout":["Importer la disposition","Layout importieren","Importar dise\xF1o","\u5BFC\u5165\u5E03\u5C40","\u30EC\u30A4\u30A2\u30A6\u30C8\u306E\u30A4\u30F3\u30DD\u30FC\u30C8","\uB808\uC774\uC544\uC6C3 \uAC00\uC838\uC624\uAE30"],"Export layout":["Exporter la disposition","Layout exportieren","Exportar dise\xF1o","\u5BFC\u51FA\u5E03\u5C40","\u30EC\u30A4\u30A2\u30A6\u30C8\u306E\u30A8\u30AF\u30B9\u30DD\u30FC\u30C8","\uB808\uC774\uC544\uC6C3 \uB0B4\uBCF4\uB0B4\uAE30"],"Reset all customizations":["R\xE9initialiser toutes les personnalisations","Alle Anpassungen zur\xFCcksetzen","Restablecer todas las personalizaciones","\u91CD\u7F6E\u6240\u6709\u81EA\u5B9A\u4E49\u9879","\u3059\u3079\u3066\u306E\u30E6\u30FC\u30B6\u30FC\u8A2D\u5B9A\u3092\u30EA\u30BB\u30C3\u30C8","\uBAA8\uB4E0 \uC0AC\uC6A9\uC790 \uC9C0\uC815 \uB2E4\uC2DC \uC124\uC815"],"Move {name} up":["Monter {name}","{name} nach oben","Subir {name}","\u4E0A\u79FB {name}","{name} \u3092\u4E0A\u3078\u79FB\u52D5","{name} \uC704\uB85C \uC774\uB3D9"],"Move {name} down":["Descendre {name}","{name} nach unten","Bajar {name}","\u4E0B\u79FB {name}","{name} \u3092\u4E0B\u3078\u79FB\u52D5","{name} \uC544\uB798\uB85C \uC774\uB3D9"],"Rename {name}":["Renommer {name}","{name} umbenennen","Cambiar el nombre de {name}","\u91CD\u547D\u540D {name}","{name} \u306E\u540D\u524D\u3092\u5909\u66F4","{name} \uC774\uB984 \uBC14\uAFB8\uAE30"],"New name of {name}":["Nouveau nom de {name}","Neuer Name von {name}","Nuevo nombre de {name}","{name} \u7684\u65B0\u540D\u79F0","{name} \u306E\u65B0\u3057\u3044\u540D\u524D","{name}\uC758 \uC0C8 \uC774\uB984"],"Remove {name}":["Supprimer {name}","{name} entfernen","Quitar {name}","\u5220\u9664 {name}","{name} \u3092\u524A\u9664","{name} \uC81C\uAC70"],"Tab of {name}":["Onglet de {name}","Registerkarte von {name}","Pesta\xF1a de {name}","{name} \u6240\u5728\u7684\u9009\u9879\u5361","{name} \u306E\u30BF\u30D6","{name}\uC758 \uD0ED"],"Add a command to {name}":["Ajouter une commande \xE0 {name}","Befehl zu {name} hinzuf\xFCgen","Agregar un comando a {name}","\u5411 {name} \u6DFB\u52A0\u547D\u4EE4","{name} \u306B\u30B3\u30DE\u30F3\u30C9\u3092\u8FFD\u52A0","{name}\uC5D0 \uBA85\uB839 \uCD94\uAC00"],"Add a command":["Ajouter une commande","Befehl hinzuf\xFCgen","Agregar un comando","\u6DFB\u52A0\u547D\u4EE4","\u30B3\u30DE\u30F3\u30C9\u306E\u8FFD\u52A0","\uBA85\uB839 \uCD94\uAC00"],"Shown for a matching selection":["Affich\xE9 pour une s\xE9lection correspondante","Wird bei passender Auswahl angezeigt","Se muestra con una selecci\xF3n adecuada","\u9009\u4E2D\u76F8\u5E94\u5185\u5BB9\u65F6\u663E\u793A","\u5BFE\u5FDC\u3059\u308B\u9078\u629E\u6642\u306B\u8868\u793A","\uD574\uB2F9 \uD56D\uBAA9 \uC120\uD0DD \uC2DC \uD45C\uC2DC"],"The file is not a ribbon layout, so nothing changed.":["Le fichier n\u2019est pas une disposition de ruban ; rien n\u2019a \xE9t\xE9 modifi\xE9.","Die Datei ist kein Men\xFCbandlayout. Es wurde nichts ge\xE4ndert.","El archivo no es un dise\xF1o de cinta; no se ha cambiado nada.","\u8BE5\u6587\u4EF6\u4E0D\u662F\u529F\u80FD\u533A\u5E03\u5C40\uFF0C\u672A\u4F5C\u4EFB\u4F55\u66F4\u6539\u3002","\u30D5\u30A1\u30A4\u30EB\u306F\u30EA\u30DC\u30F3 \u30EC\u30A4\u30A2\u30A6\u30C8\u3067\u306F\u306A\u3044\u305F\u3081\u3001\u4F55\u3082\u5909\u66F4\u3055\u308C\u3066\u3044\u307E\u305B\u3093\u3002","\uD30C\uC77C\uC774 \uB9AC\uBCF8 \uBA54\uB274 \uB808\uC774\uC544\uC6C3\uC774 \uC544\uB2C8\uBBC0\uB85C \uBCC0\uACBD\uB41C \uB0B4\uC6A9\uC774 \uC5C6\uC2B5\uB2C8\uB2E4."],"The layout was exported by another app, so nothing changed.":["La disposition provient d\u2019une autre application ; rien n\u2019a \xE9t\xE9 modifi\xE9.","Das Layout stammt aus einer anderen App. Es wurde nichts ge\xE4ndert.","El dise\xF1o procede de otra aplicaci\xF3n; no se ha cambiado nada.","\u8BE5\u5E03\u5C40\u7531\u5176\u4ED6\u5E94\u7528\u5BFC\u51FA\uFF0C\u672A\u4F5C\u4EFB\u4F55\u66F4\u6539\u3002","\u30EC\u30A4\u30A2\u30A6\u30C8\u306F\u5225\u306E\u30A2\u30D7\u30EA\u306E\u3082\u306E\u3067\u3042\u308B\u305F\u3081\u3001\u4F55\u3082\u5909\u66F4\u3055\u308C\u3066\u3044\u307E\u305B\u3093\u3002","\uB2E4\uB978 \uC571\uC5D0\uC11C \uB0B4\uBCF4\uB0B8 \uB808\uC774\uC544\uC6C3\uC774\uBBC0\uB85C \uBCC0\uACBD\uB41C \uB0B4\uC6A9\uC774 \uC5C6\uC2B5\uB2C8\uB2E4."],"The layout was imported.":["La disposition a \xE9t\xE9 import\xE9e.","Das Layout wurde importiert.","Se ha importado el dise\xF1o.","\u5DF2\u5BFC\u5165\u5E03\u5C40\u3002","\u30EC\u30A4\u30A2\u30A6\u30C8\u3092\u30A4\u30F3\u30DD\u30FC\u30C8\u3057\u307E\u3057\u305F\u3002","\uB808\uC774\uC544\uC6C3\uC744 \uAC00\uC838\uC654\uC2B5\uB2C8\uB2E4."]};function ae(e){let t=I(e);return(u,a="")=>O(ue[u][t]??u,{name:a})}function T(e,t,u){let a=[...e],o=a.indexOf(t),i=o+u;return o<0||i<0||i>=a.length||([a[o],a[i]]=[a[i],a[o]]),a}var p=(e,t)=>Object.fromEntries(Object.entries(e).filter(([u])=>!t.has(u))),A=e=>e.map(({key:t})=>t),oe=class{constructor(e,t,u="en"){this.catalog=e,this.layout=t,this.tabs=te(e,t,u)}catalog;layout;tabs;get movableTabs(){return this.tabs.filter(e=>!e.contextual)}moveTab(e,t){return{...this.layout,tabs:T(A(this.movableTabs),e,t)}}moveGroup(e,t,u){return this.#t({[e]:T(this.#e(e),t,u)})}moveGroupTo(e,t,u){if(e===u)return this.layout;let a=Object.entries({...this.layout.groups,[e]:this.#e(e)}).map(([o,i])=>[o,i.filter(d=>d!==t)]);return this.#t({...Object.fromEntries(a),[u]:[...this.#e(u),t]})}moveCommand(e,t,u){return this.#a(e,T(this.#u(e),t,u))}addCommand(e,t){return this.#a(e,[...new Set([...this.#u(e),t])])}removeCommand(e,t){return this.#a(e,this.#u(e).filter(u=>u!==t))}rename(e,t){let u=t.replace(/[\s\p{Cc}\p{Cf}]+/gu," ").trim(),a=p(this.layout.names,new Set([e])),o=this.catalog.flatMap(i=>[i,...i.groups]).find(i=>i.key===e)?.label;return $(u)?{...this.layout,names:u===o?a:{...a,[e]:u}}:o===void 0?this.layout:{...this.layout,names:a}}setTabHidden(e,t){let u=this.layout.hiddenTabs.filter(a=>a!==e);return{...this.layout,hiddenTabs:t?[...u,e]:u}}setCommandHidden(e,t){let u=this.layout.hidden.filter(a=>a!==e);return{...this.layout,hidden:t?[...u,e]:u}}addTab(e){let t=this.#o("tab");return t===void 0?void 0:{key:t,layout:{...this.layout,tabs:[...A(this.movableTabs),t],names:{...this.layout.names,[t]:e}}}}addGroup(e,t){let u=this.#o("group");if(u===void 0)return;let a=this.#t({[e]:[...this.#e(e),u]});return{key:u,layout:{...a,names:{...a.names,[u]:t}}}}removeGroup(e,t){let u=new Set([t]);return{...this.#t({[e]:this.#e(e).filter(a=>a!==t)}),names:p(this.layout.names,u),commands:p(this.layout.commands,u)}}removeTab(e){if(!w(e))return this.layout;let t=this.tabs.find(a=>a.key===e)?.groups??[],u=new Set([e,...A(t.filter(a=>a.custom))]);return{...this.layout,tabs:this.layout.tabs.filter(a=>a!==e),hiddenTabs:this.layout.hiddenTabs.filter(a=>a!==e),names:p(this.layout.names,u),groups:p(this.layout.groups,u),commands:p(this.layout.commands,u)}}#e(e){return A(this.tabs.find(t=>t.key===e)?.groups??[])}#u(e){return this.tabs.flatMap(t=>t.groups).filter(({key:t})=>t===e).flatMap(({commands:t})=>t.map(({id:u})=>u))}#t(e){return{...this.layout,groups:{...this.layout.groups,...e}}}#a(e,t){return{...this.layout,commands:{...this.layout.commands,[e]:t}}}#o(e){let t=new Set([...this.layout.tabs,...Object.keys(this.layout.names),...Object.values(this.layout.groups).flat()]);if(Object.keys(this.layout.names).length>=g.entries)return;let u=1;for(;t.has(v(e,u))||F(this.layout.groups,v(e,u));)u++;return v(e,u)}},J="ooxml-ribbon-layout",V=1,Q=1e6,m=class extends Error{constructor(e){super(e==="product"?"The layout is for another product":"Not a ribbon layout file"),this.reason=e,this.name="RibbonLayoutFileError"}reason},ie=(e,t)=>`${JSON.stringify({format:J,version:V,product:e,layout:t},void 0,"	")}
`;function P(e,t){let u=e&&typeof e=="object"&&!Array.isArray(e)?Object.keys(e):[];if(u.length!==t.length||!t.every(a=>u.includes(a)))throw new m("invalid");return e}function B(e){if(!Array.isArray(e)||e.length>g.entries||!e.every(D)||new Set(e).size!==e.length)throw new m("invalid");return e}function k(e,t){let u=e&&typeof e=="object"&&!Array.isArray(e)?Object.entries(e):void 0;if(!u||u.length>g.entries||!u.every(([a])=>D(a)))throw new m("invalid");return Object.fromEntries(u.map(([a,o])=>[a,t(o)]))}function ne(e){if(!$(e))throw new m("invalid");return e}function se(e,t){if(t.length>Q)throw new m("invalid");let u;try{u=JSON.parse(t)}catch{throw new m("invalid")}let a=P(u,["format","version","product","layout"]);if(a.format!==J||a.version!==V)throw new m("invalid");if(a.product!==e)throw new m("product");let o=P(a.layout,["hidden","hiddenTabs","tabs","names","groups","commands"]);return{hidden:B(o.hidden),hiddenTabs:B(o.hiddenTabs),tabs:B(o.tabs),names:k(o.names,ne),groups:k(o.groups,B),commands:k(o.commands,B)}}var re=`:host {
	display: block;
	font-size: var(--office-font-size-sm);
}
.note {
	margin: 0 0 var(--office-space-2);
	color: var(--office-muted-foreground);
}
.message:empty {
	display: none;
}
.message {
	margin: 0 0 var(--office-space-2);
}
.actions {
	display: flex;
	flex-wrap: wrap;
	gap: var(--office-space-2);
	margin-bottom: var(--office-space-2);
}
button,
select,
input[type='text'] {
	min-height: var(--office-control-height);
	padding: 0 var(--office-space-2);
	border: var(--office-border-width) solid var(--office-control-border);
	border-radius: var(--office-radius);
	background: var(--office-background);
	color: inherit;
	font: inherit;
}
button {
	cursor: pointer;
}
button:hover:not(:disabled) {
	background: var(--office-selected);
}
button:disabled {
	opacity: 0.4;
	cursor: default;
}
button.small {
	min-width: var(--office-control-height);
	padding: 0 var(--office-space-1);
	border-color: transparent;
	background: transparent;
	color: var(--office-muted-foreground);
}
button:focus-visible,
select:focus-visible,
input:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: calc(-1 * var(--office-focus-width));
}
section {
	margin: 0 0 var(--office-space-4);
}
h3 {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--office-space-1);
	margin: 0 0 var(--office-space-1);
	padding-bottom: var(--office-space-0);
	border-bottom: var(--office-border-width) solid var(--office-border);
	font-size: var(--office-font-size-sm);
	font-weight: 600;
}
h3 .note {
	margin: 0;
	font-weight: 400;
}
.new-group {
	margin-inline-start: auto;
	font-weight: 400;
}
fieldset {
	min-width: 0;
	margin: 0 0 var(--office-space-2);
	padding: var(--office-space-1) var(--office-space-2-5) var(--office-space-2);
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius);
}
legend {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--office-space-1);
	padding: 0 var(--office-space-1);
}
.commands {
	columns: 2 240px;
	column-gap: var(--office-space-4);
}
.command {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	break-inside: avoid;
}
.row {
	display: inline-flex;
	flex: 1;
	align-items: center;
	gap: var(--office-space-1);
	min-height: var(--office-control-height);
}
@media (forced-colors: active) {
	button.small {
		border-color: ButtonText;
	}
}
`,le=class extends L{static styles=N(re);static properties={catalog:{attribute:!1},layout:{attribute:!1},product:{type:String},locale:{type:String},tabsOnly:{attribute:"tabs-only",...x},noNewGroups:{attribute:"no-new-groups",...x},renaming:{state:!0},message:{state:!0}};focusNext=[];constructor(){super(),this.catalog=[],this.layout=E,this.product="word",this.locale="en",this.tabsOnly=!1,this.noNewGroups=!1,this.renaming=null,this.message=""}get edit(){return new oe(this.catalog,this.layout,this.locale)}get text(){return ae(this.locale)}change(e,...t){this.focusNext=t,this.message="",this.layout=e,this.fire("office-ribbon-layout",{layout:e,reset:e===E})}moved(e,t,u){this.change(e,`move:${t}:${u}`,`move:${t}:${-u}`)}updated(){let e=this.focusNext;this.focusNext=[];for(let t of e){let u=this.renderRoot.querySelector(`[data-focus="${CSS.escape(t)}"]:not(:disabled)`);if(u){u.focus(),u instanceof HTMLInputElement&&u.type==="text"&&u.select();return}}}startRename(e){this.focusNext=[`name:${e}`],this.renaming=e}finishRename(e,t,u=!0){if(this.renaming!==e)return;this.renaming=null;let a=u?[`rename:${e}`]:[];t!==void 0?this.change(this.edit.rename(e,t),...a):(this.focusNext=a,this.requestUpdate())}addTab(){let e=this.edit.addTab(this.text("New Tab"));e&&(this.change(e.layout),this.startRename(e.key))}addGroup(e){let t=this.edit.addGroup(e,this.text("New Group"));t&&(this.change(t.layout),this.startRename(t.key))}exportFile(){let e=URL.createObjectURL(new Blob([ie(this.product,this.layout)],{type:"application/json"})),t=this.ownerDocument.createElement("a");t.href=e,t.download=`${this.product}-ribbon.json`,t.click(),setTimeout(()=>URL.revokeObjectURL(e),0)}async importFile(e){let t=e.currentTarget,u=t.files?.[0];if(t.value="",!!u)try{if(u.size>Q)throw new m("invalid");this.change(se(this.product,await u.text())),this.message=this.text("The layout was imported.")}catch(a){this.message=this.text(a instanceof m&&a.reason==="product"?"The layout was exported by another app, so nothing changed.":"The file is not a ribbon layout, so nothing changed.")}}button(e){return s`<button
			type="button"
			class="small"
			data-focus=${e.focus}
			aria-label=${e.label}
			title=${e.label}
			?disabled=${e.disabled??!1}
			@click=${e.run}
		>
			<span aria-hidden="true">${e.face}</span>
		</button>`}moveButtons(e,t,u,a,o){return[-1,1].map(i=>this.button({label:this.text(i<0?"Move {name} up":"Move {name} down",t),face:i<0?"\u2191":"\u2193",focus:`move:${e}:${i}`,disabled:i<0?u===0:u===a-1,run:()=>this.moved(o(i),e,i)}))}name(e,t){if(this.renaming!==e)return s`<span class="name">${t}</span>`;let u=a=>a.currentTarget.value;return s`<input
			type="text"
			data-focus=${`name:${e}`}
			aria-label=${this.text("New name of {name}",t)}
			maxlength=${g.name}
			.value=${t}
			@blur=${a=>this.finishRename(e,u(a),!1)}
			@keydown=${a=>{a.key!=="Enter"&&a.key!=="Escape"||(a.preventDefault(),a.stopPropagation(),this.finishRename(e,a.key==="Enter"?u(a):void 0))}}
		/>`}renameButton(e,t){return this.button({label:this.text("Rename {name}",t),face:"\u270E",focus:`rename:${e}`,run:()=>this.startRename(e)})}removeButton(e,t,u){return this.button({label:this.text("Remove {name}",t),face:"\xD7",focus:`remove:${e}`,run:u})}commandRow(e,t,u){let{hidden:a}=this.layout,o=`${e.key}|${t.id}`;return s`<div class="command">
			${e.custom?s`<span class="row">${t.label}</span>`:(t.parts??[t]).map(({id:i,label:d})=>s`<label class="row"
									><input
										type="checkbox"
										.checked=${!a.includes(i)}
										@change=${h=>this.change(this.edit.setCommandHidden(i,!h.currentTarget.checked))}
									/><span>${d}</span></label
								>`)}
			${this.moveButtons(o,t.label,u,e.commands.length,i=>this.edit.moveCommand(e.key,t.id,i))}
			${e.custom?this.removeButton(o,t.label,()=>this.change(this.edit.removeCommand(e.key,t.id),`add:${e.key}`)):l}
		</div>`}addCommandSelect(e){let t=new Set(e.commands.map(({id:u})=>u));return s`<select
			data-focus=${`add:${e.key}`}
			aria-label=${this.text("Add a command to {name}",e.label)}
			.value=${""}
			@change=${u=>{let a=u.currentTarget,o=a.value;a.value="",o&&this.change(this.edit.addCommand(e.key,o),`add:${e.key}`)}}
		>
			<option value="">${this.text("Add a command")}</option>
			${W(this.catalog).filter(({id:u})=>!t.has(u)).map(({id:u,label:a})=>s`<option value=${u}>${a}</option>`)}
		</select>`}groupSection(e,t,u,a){return s`<fieldset data-group=${t.key}>
			<legend>
				${this.name(t.key,t.label)}
				${this.moveButtons(t.key,t.label,u,e.groups.length,o=>this.edit.moveGroup(e.key,t.key,o))}
				${this.renameButton(t.key,t.label)}
				${e.contextual?l:s`<select
								data-focus=${`tab:${t.key}`}
								aria-label=${this.text("Tab of {name}",t.label)}
								@change=${o=>this.change(this.edit.moveGroupTo(e.key,t.key,o.currentTarget.value),`tab:${t.key}`)}
							>
								${a.map(({key:o,label:i})=>s`<option value=${o} ?selected=${o===e.key}>${i}</option>`)}
							</select>`}
				${t.custom?this.removeButton(t.key,t.label,()=>this.change(this.edit.removeGroup(e.key,t.key),`new-group:${e.key}`)):l}
			</legend>
			<div class="commands">
				${y(t.commands,({id:o})=>o,(o,i)=>this.commandRow(t,o,i))}
			</div>
			${t.custom?this.addCommandSelect(t):l}
		</fieldset>`}tabSection(e,t,u){let a=!e.hidden&&u.filter(({hidden:o})=>!o).length===1;return s`<section data-tab=${e.key}>
			<h3>
				${e.contextual?l:s`<input
								type="checkbox"
								aria-label=${e.label}
								.checked=${!e.hidden}
								?disabled=${a}
								@change=${o=>this.change(this.edit.setTabHidden(e.key,!o.currentTarget.checked))}
							/>`}
				${this.name(e.key,e.label)}
				${e.contextual?s`<span class="note">${this.text("Shown for a matching selection")}</span>`:this.moveButtons(e.key,e.label,t,u.length,o=>this.edit.moveTab(e.key,o))}
				${this.renameButton(e.key,e.label)}
				${e.custom?this.removeButton(e.key,e.label,()=>this.change(this.edit.removeTab(e.key),"new-tab")):l}
				${e.contextual||b(this.tabsOnly)||b(this.noNewGroups)?l:s`<button
								type="button"
								class="new-group"
								data-focus=${`new-group:${e.key}`}
								aria-label=${this.text("New Group in {name}",e.label)}
								@click=${()=>this.addGroup(e.key)}
							>
								${this.text("New Group")}
							</button>`}
			</h3>
			${b(this.tabsOnly)?l:y(e.groups,({key:o})=>o,(o,i)=>this.groupSection(e,o,i,u))}
		</section>`}render(){let{tabs:e,movableTabs:t}=this.edit,u=b(this.tabsOnly);return s`
			<p class="note">
				${this.text(u?"Choose the tabs the ribbon shows, their names and their order.":"Choose the tabs, groups and commands the ribbon shows, and their order.")}
			</p>
			<div class="actions">
				${u?l:s`<button type="button" data-focus="new-tab" @click=${this.addTab}>
								${this.text("New Tab")}
							</button>`}
				<button
					type="button"
					@click=${()=>this.renderRoot.querySelector('input[type="file"]')?.click()}
				>
					${this.text("Import layout")}
				</button>
				<input
					type="file"
					accept=".json,application/json"
					aria-label=${this.text("Import layout")}
					hidden
					@change=${this.importFile}
				/>
				<button type="button" @click=${this.exportFile}>${this.text("Export layout")}</button>
				<button
					type="button"
					data-focus="reset"
					@click=${()=>this.change(E,"reset")}
				>
					${this.text("Reset all customizations")}
				</button>
			</div>
			<p class="message" role="status">${this.message}</p>
			${y(e,({key:a})=>a,a=>this.tabSection(a,t.indexOf(a),t))}
		`}},Z=S("office-ui-ribbon-customizer",()=>le);function ve(e,t,u){Z();let a=t.ribbon(),o=K(),i=document.createElement("office-ui-ribbon-customizer");i.product="word",i.locale=u,a&&(i.catalog=H(a,new Set(t.customization().hiddenActions))),i.layout={...o,hidden:[...new Set([...t.hiddenActions(),...o.hidden])]},i.addEventListener("office-ribbon-layout",d=>{let h=d.detail.layout;a?Y(a,h):q(h),t.setHiddenActions([...h.hidden])}),e.replaceChildren(i)}export{ve as renderCustomizeRibbon};
