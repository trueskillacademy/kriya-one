import{C as f}from"./N5SXPAUW.js";import{a as p}from"./E5RQQY7P.js";import{h as n,l as u}from"./LQT7J3TJ.js";import{g as d}from"./2BM6P2OY.js";import{b as l,f as h}from"./5C7XULRA.js";var w=`:host {
	display: grid;
	grid-template-columns: minmax(
			calc(var(--office-space-6) * 5),
			calc(var(--office-space-4) * 10)
		) minmax(0, 1fr) minmax(calc(var(--office-space-4) * 10), calc(var(--office-space-5) * 11));
	gap: var(--office-space-3);
	min-height: calc(var(--office-space-5) * 14);
	font-family: var(--office-font);
	font-size: var(--office-font-size);
	color: var(--office-foreground);
}
[hidden] {
	display: none !important;
}
.categories {
	display: flex;
	flex-direction: column;
	gap: var(--office-space-1);
	padding-right: var(--office-space-2);
	border-right: var(--office-border-width) solid var(--office-border);
}
.category {
	min-height: var(--office-control-height-md);
	padding: var(--office-space-1) var(--office-space-2);
	border: var(--office-border-width) solid transparent;
	border-radius: var(--office-radius);
	background: transparent;
	color: inherit;
	font: inherit;
	text-align: left;
	cursor: pointer;
}
.category:hover {
	background: var(--office-surface);
}
.category[aria-pressed='true'] {
	background: var(--office-selected);
	border-color: var(--office-accent);
}
.layouts {
	display: grid;
	grid-template-columns: repeat(3, minmax(0, 1fr));
	align-content: start;
	gap: var(--office-space-2);
	max-height: calc(var(--office-space-6) * 15);
	overflow-y: auto;
	padding: var(--office-space-1);
}
.layout {
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: var(--office-space-1);
	padding: var(--office-space-2);
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius);
	background: var(--office-background);
	color: inherit;
	font: inherit;
	cursor: pointer;
}
.layout:hover {
	background: var(--office-surface);
}
.layout[aria-selected='true'] {
	border-color: var(--office-accent);
	background: var(--office-selected);
}
.tile {
	display: flex;
	align-items: center;
	justify-content: center;
	width: calc(var(--office-space-4) * 4);
	height: calc(var(--office-space-5) * 2);
	overflow: hidden;
	pointer-events: none;
}
.tile > * {
	max-width: 100%;
	max-height: 100%;
}
.name {
	font-size: var(--office-font-size-2xs);
	line-height: 1.2;
	text-align: center;
}
.details {
	display: flex;
	flex-direction: column;
	gap: var(--office-space-2);
	min-width: 0;
}
.preview {
	display: flex;
	align-items: center;
	justify-content: center;
	aspect-ratio: 200 / 125;
	overflow: hidden;
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius);
	background: var(--office-background);
}
.preview > * {
	max-width: 100%;
	max-height: 100%;
}
.title {
	margin: 0;
	font-size: var(--office-font-size);
	font-weight: 600;
}
.description {
	margin: 0;
	color: var(--office-muted-foreground);
	font-size: var(--office-font-size-sm);
}
.items {
	display: flex;
	flex-direction: column;
	gap: var(--office-space-1);
}
.items > span {
	font-size: var(--office-font-size-sm);
	color: var(--office-muted-foreground);
}
textarea {
	box-sizing: border-box;
	width: 100%;
	padding: var(--office-space-1) var(--office-space-2);
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius);
	background: var(--office-background);
	color: inherit;
	font: inherit;
	resize: vertical;
}
button:focus-visible,
textarea:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: 0;
}
@media (max-width: 40em) {
	:host {
		grid-template-columns: minmax(0, 1fr);
	}
	.categories {
		flex-direction: row;
		flex-wrap: wrap;
		padding-right: 0;
		border-right: 0;
	}
}
@media (forced-colors: active) {
	.category[aria-pressed='true'],
	.layout[aria-selected='true'] {
		border-color: Highlight;
		outline: var(--office-focus-width) solid Highlight;
	}
}
`,v={categories:"SmartArt categories",layouts:"SmartArt layouts",items:"Items (one per line)"},g={width:64,height:40},m={width:200,height:125},y=3,b=(e,t)=>e.length===t.length&&e.every((r,s)=>r===t[s]),x=class extends u{static styles=n(w);static properties={itemsEditor:{type:Boolean,attribute:"items-editor"},accent:{type:String}};categoryList=[];layoutList=[];text=v;draw;shown="";choice={layout:"",items:[]};previews=new Map;late;lateDraws=new Map;live;constructor(){super(),this.itemsEditor=!1,this.accent=null}get categories(){return this.categoryList}set categories(e){this.categoryList=e,e.some(t=>t.id===this.shown)||this.showCategory(e[0]?.id),this.requestUpdate("categories")}get layouts(){return this.layoutList}set layouts(e){this.layoutList=e,this.previews.clear(),this.lateDraws.clear(),e.some(t=>t.id===this.choice.layout)||this.showCategory(this.shown),this.requestUpdate("layouts")}get labels(){return this.text}set labels(e){this.text={...v,...e},this.requestUpdate("labels")}get drawPreview(){return this.draw}set drawPreview(e){this.draw=e,this.previews.clear(),this.requestUpdate("drawPreview")}get drawLatePreview(){return this.late}set drawLatePreview(e){this.late=e,e&&!this.live&&import("./GNPAU3HL.js").then(t=>{this.live??=new t.LiveTiles(()=>this.requestUpdate()),this.requestUpdate()},()=>{}),this.lateDraws.clear(),this.previews.clear(),this.requestUpdate("drawLatePreview")}get category(){return this.shown}set category(e){this.showCategory(e),this.requestUpdate("category")}get value(){let e=this.choice.items.map(t=>t.trim()).filter(Boolean);return{layout:this.choice.layout,items:e}}set value(e){this.choice={layout:e.layout,items:[...e.items]};let t=this.layoutList.find(r=>r.id===e.layout);t&&(this.shown=t.category),this.requestUpdate("value")}showCategory(e){if(this.shown=e??"",this.layoutList.find(r=>r.id===this.choice.layout)?.category===this.shown)return;let t=this.layoutList.find(r=>r.category===this.shown);this.choice={layout:t?.id??"",items:[...t?.defaultItems??[]]}}pick(e){let t=this.layoutList.find(s=>s.id===this.choice.layout),r=t&&!b(this.choice.items,t.defaultItems??[]);this.choice={layout:e.id,items:r?this.choice.items:[...e.defaultItems??[]]},this.requestUpdate("value"),this.fire("office-smartart-change",this.value)}chooseCategory(e){let t=this.choice.layout;this.showCategory(e),this.requestUpdate("category"),this.choice.layout!==t&&this.fire("office-smartart-change",this.value)}visible(){return this.layoutList.filter(e=>e.category===this.shown)}onTileKey(e,t){let r=this.visible(),s={ArrowRight:1,ArrowLeft:-1,ArrowDown:y,ArrowUp:-y},a;if(e.key in s)a=Math.min(r.length-1,Math.max(0,t+s[e.key]));else if(e.key==="Home")a=0;else if(e.key==="End")a=r.length-1;else if(e.key==="Enter"){e.preventDefault(),this.fire("office-smartart-activate",this.value);return}let i=a===void 0?void 0:r[a];i&&(e.preventDefault(),this.pick(i),[...this.renderRoot.querySelectorAll("[data-layout]")].find(o=>o.dataset.layout===i.id)?.focus())}lateDraw(e,t){let r=this.late;if(!r)return;let s=`${t?"t":"p"}:${e.id}`,a=this.lateDraws.get(s);if(a)return a;let i=()=>r(e,t?g:m);return this.lateDraws.set(s,i),i}updated(){if(!this.live)return;let e=[],t=(a,i,o)=>{let c=this.lateDraw(i,o);a&&c&&e.push({element:a,draw:c})},r=this.layoutList.find(a=>a.id===this.choice.layout);r&&t(this.renderRoot.querySelector(".preview"),r,!1);let s=this.renderRoot.querySelectorAll("[data-layout]");this.visible().forEach((a,i)=>t(s[i]??null,a,!0)),this.isConnected&&this.live?.show(e)}connectedCallback(){super.connectedCallback(),this.requestUpdate()}disconnectedCallback(){super.disconnectedCallback(),this.live?.stop()}preview(e,t){let r=this.live?.svg(this.lateDraw(e,t)),s=`${r?"late-":""}${t?"t":"p"}:${e.id}`;if(this.previews.has(s))return this.previews.get(s)??null;let a=t?g:m,i;try{i=r??this.draw?.(e,a,t)}catch{i=void 0}let o=i??f(e.family??e.category,this.accent??void 0,a),c=typeof o=="string"?p(this.ownerDocument,o):o;return this.previews.set(s,c),c}render(){let e=this.text,t=this.visible(),r=this.layoutList.find(i=>i.id===this.choice.layout),s=this.categoryList.find(i=>i.id===this.shown),a=t.some(i=>i.id===this.choice.layout)?this.choice.layout:t[0]?.id;return l`<nav class="categories" aria-label=${e.categories}
				>${this.categoryList.map(i=>l`<button
							type="button"
							class="category"
							data-category=${i.id}
							aria-pressed=${i.id===this.shown?"true":"false"}
							@click=${()=>this.chooseCategory(i.id)}
							>${i.label}</button
						>`)}</nav
			><div class="layouts" role="listbox" aria-label=${e.layouts}
				>${t.map((i,o)=>l`<button
							type="button"
							class="layout"
							role="option"
							data-layout=${i.id}
							title=${i.label}
							aria-selected=${i.id===this.choice.layout?"true":"false"}
							tabindex=${i.id===a?"0":"-1"}
							@click=${()=>this.pick(i)}
							@dblclick=${()=>{this.pick(i),this.fire("office-smartart-activate",this.value)}}
							@keydown=${c=>this.onTileKey(c,o)}
							><span class="tile" aria-hidden="true">${this.preview(i,!0)??h}</span
							><span class="name">${i.label}</span></button
						>`)}</div
			><div class="details" aria-live="polite"
				>${r?l`<div class="preview" aria-hidden="true"
									>${this.preview(r,!1)??h}</div
								><h3 class="title">${r.label}</h3
								>${s?.description?l`<p class="description">${s.description}</p>`:h}`:h}${this.itemsEditor?l`<label class="items"
								><span>${e.items}</span
								><textarea
									data-key="items"
									rows="5"
									aria-label=${e.items}
									.value=${this.choice.items.join(`
`)}
									@input=${i=>{let o=i.target.value;this.choice={...this.choice,items:o.split(`
`)},this.fire("office-smartart-change",this.value)}}
								></textarea>
							</label>`:h}</div
			>`}},z=d("office-ui-smartart-picker",()=>x);export{z as a};
