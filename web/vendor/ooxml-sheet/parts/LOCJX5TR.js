import{h as $,i as x,j as S}from"./XJFLWAZW.js";import{f as b}from"./DRATAJNX.js";import{g as u,k as g,o as p}from"./Y7QWONCA.js";import{b as n,f as d}from"./5C7XULRA.js";import{e as m,f as v,g as y}from"./EAHOEAIH.js";var C={ArrowUp:[-1,0],ArrowDown:[1,0],ArrowLeft:[0,-1],ArrowRight:[0,1]};function E(e,t,a,i){return e>=0&&t>=0&&e<a&&t<i&&!(e===0&&t===0)}function h(e,t,[a,i],s,o){return E(e+a,t+i,s,o)?{row:e+a,col:t+i}:{row:e,col:t}}function k(e,t,a,i,s,o){if(e.ctrlKey||e.metaKey||e.altKey)return{type:"native"};let r=C[e.key];if(r)return t==="edit"?{type:"native"}:{type:"move",...h(a,i,r,s,o)};switch(e.key){case"F2":return{type:"edit"};case"Escape":return{type:"revert"};case"Enter":return{type:"move",...h(a,i,e.shiftKey?[-1,0]:[1,0],s,o)};case"Tab":{let l=h(a,i,e.shiftKey?[0,-1]:[0,1],s,o);return l.col===i?{type:"native"}:{type:"move",...l}}case"Backspace":case"Delete":return t==="ready"?{type:"typing"}:{type:"native"};default:return e.key.length===1&&t==="ready"?{type:"typing"}:{type:"native"}}}var w={heading:"Data",addCategory:"Add category",addSeries:"Add series",addCategoryShort:"Cat",addSeriesShort:"Series",removeCategory:"Remove category",removeSeries:"Remove series",categories:"Categories",seriesName:"Series {number}",categoryLabel:"Categories {number}",valueCell:"{name} value {number}",summary:"{series} series \xB7 {categories} categories",invalidNumber:"Enter a number"};function c(e,t){return e.replace(/\{\{?(\w+)\}?\}/g,(a,i)=>i in t?String(t[i]):a)}var D=`:host {
	display: flex;
	flex-direction: column;
	gap: var(--office-space-1-5);
	min-width: 0;
	font-family: var(--office-font);
	font-size: var(--office-font-size-xs);
	color: var(--office-foreground);
}
:host([hidden]),
[hidden] {
	display: none !important;
}
.head {
	display: flex;
	align-items: center;
	gap: var(--office-space-1-5);
}
.heading {
	font-weight: var(--office-font-weight-bold);
}
.actions {
	display: flex;
	gap: var(--office-space-1);
	margin-inline-start: auto;
}
.actions button {
	min-height: var(--office-control-height-xs);
	padding: 0 var(--office-space-1-5);
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius-sm);
	background: var(--office-surface);
	color: inherit;
	font: inherit;
	cursor: pointer;
}
.actions button:hover {
	background: var(--office-selected);
}
.summary,
.status {
	color: var(--office-muted-foreground);
}
.status:empty {
	display: none;
}
/* Wide sheets scroll inside the element; the pane around it never scrolls sideways. */
.scroll {
	overflow-x: auto;
}
table {
	width: 100%;
	border-collapse: collapse;
}
th,
td {
	min-width: calc(var(--office-space-4) * 4);
	padding: var(--office-space-px);
	border: var(--office-border-width) solid var(--office-border);
	font-weight: normal;
	text-align: start;
}
thead th,
th.category {
	background: var(--office-surface);
}
/* The category column stays in view while the value columns scroll. */
th.corner,
th.category {
	position: sticky;
	inset-inline-start: 0;
	z-index: 1;
}
.header {
	display: flex;
	align-items: center;
	gap: var(--office-space-0);
}
.cell {
	box-sizing: border-box;
	width: 100%;
	min-width: 0;
	height: var(--office-control-height-xs);
	padding: 0 var(--office-space-1);
	border: var(--office-border-width) solid transparent;
	border-radius: var(--office-radius-xs);
	background: transparent;
	color: inherit;
	font: inherit;
	outline: none;
}
td .cell {
	text-align: end;
	font-variant-numeric: tabular-nums;
}
.cell:focus {
	border-color: var(--office-accent);
	background: var(--office-background);
}
.cell:disabled {
	opacity: 0.6;
}
/* The cell of the chart part picked on the canvas. */
.cell.highlight {
	box-shadow: inset 0 0 0 var(--office-border-width) var(--office-accent);
}
.remove {
	flex: none;
	width: var(--office-icon-size-md);
	padding: 0;
	border: none;
	background: transparent;
	color: var(--office-muted-foreground);
	cursor: pointer;
}
.remove:hover {
	color: var(--office-danger);
}
@media (pointer: coarse), (max-width: 767px) {
	.actions button,
	.remove {
		min-width: var(--office-touch-target);
		min-height: var(--office-touch-target);
	}
}
`,T={categories:[],series:[]},K=class extends p{static styles=g(D);static properties={data:{attribute:!1},highlight:{attribute:!1},disabled:{type:Boolean,reflect:!0},locale:{type:String}};text=w;mode="ready";invalid=!1;highlightKey=null;constructor(){super(),this.data=T,this.highlight=null,this.disabled=!1,this.locale=""}get labels(){return this.text}set labels(e){this.text={...w,...e},this.requestUpdate("labels")}get language(){return this.locale||globalThis.navigator?.language||void 0}parse=e=>v(e,this.language);cellText(e,t){if(e===0)return this.data.series[t-1]?.name??"";if(t===0)return this.data.categories[e-1]??"";let a=this.data.series[t-1]?.values[e-1];return typeof a=="number"?y(a,this.language):""}emitEdits(e){if(e.length===0||this.disabled)return;this.data=$(this.data,e);let t={edits:e,data:this.data};this.fire("office-chart-data-change",t)}position(e){return{row:Number(e.dataset.row),col:Number(e.dataset.col)}}commit(e){let t=this.position(e);if(e.value===this.cellText(t.row,t.col))return;let a=x(t,e.value,this.parse);this.invalid=a===null,a&&this.emitEdits([a]),this.requestUpdate()}focusCell(e,t){let a=this.renderRoot.querySelector(`input[data-row="${e}"][data-col="${t}"]`);a?.focus(),a?.select()}onKeyDown(e){e.stopPropagation();let t=e.target,{row:a,col:i}=this.position(t),s=this.data.categories.length+1,o=this.data.series.length+1,r=k(e,this.mode,a,i,s,o);if(r.type!=="native"){if(r.type==="typing"){this.mode="enter";return}e.preventDefault(),r.type==="edit"?(this.mode="edit",t.setSelectionRange(t.value.length,t.value.length)):r.type==="revert"?(t.value=this.cellText(a,i),this.mode="ready",this.invalid=!1,this.requestUpdate(),t.select()):(this.commit(t),this.focusCell(r.row,r.col))}}onFocus(e){this.mode="ready",e.target.select()}onPaste(e){e.stopPropagation();let t=e.clipboardData?.getData("text/plain")??"";if(!/[\t\n\r]/.test(t.replace(/\r?\n$/,"")))return;e.preventDefault();let a=this.position(e.target);this.emitEdits(S(this.data,a,m(t),this.parse))}updated(){let{highlight:e}=this,t=e?`${e.series}:${e.point??""}`:null;t!==null&&t!==this.highlightKey&&this.renderRoot.querySelector(".highlight")?.scrollIntoView?.({block:"nearest",inline:"nearest"}),this.highlightKey=t}cell(e,t,a,i){return n`<input
			type="text"
			class=${i?"cell highlight":"cell"}
			inputmode=${e>0&&t>0?"decimal":"text"}
			data-row=${e}
			data-col=${t}
			aria-label=${a}
			?disabled=${this.disabled}
			.value=${b(this.cellText(e,t))}
			@focus=${this.onFocus}
			@keydown=${this.onKeyDown}
			@change=${s=>this.commit(s.target)}
			@paste=${this.onPaste}
			@copy=${s=>s.stopPropagation()}
			@cut=${s=>s.stopPropagation()}
		/>`}removeButton(e,t){return n`<button
			type="button"
			class="remove"
			title=${e}
			aria-label=${e}
			@click=${()=>this.emitEdits([t])}
			>×</button
		>`}render(){let{categories:e,series:t}=this.data,a=this.text,i=!this.disabled,s=this.highlight;return n`<div class="head"
				><span class="heading">${a.heading}</span>${i?n`<span class="actions"
								><button
									type="button"
									data-action="add-category"
									title=${a.addCategory}
									aria-label=${a.addCategory}
									@click=${()=>this.emitEdits([{kind:"add-category"}])}
									>+ ${a.addCategoryShort}</button
								><button
									type="button"
									data-action="add-series"
									title=${a.addSeries}
									aria-label=${a.addSeries}
									@click=${()=>this.emitEdits([{kind:"add-series"}])}
									>+ ${a.addSeriesShort}</button
								></span
							>`:d}</div
			><div class="summary"
				>${c(a.summary,{series:t.length,categories:e.length})}</div
			><div class="scroll"
				><table role="grid" aria-label=${a.heading}
					><thead
						><tr
							><th class="corner" aria-label=${a.categories}></th>${t.map((o,r)=>n`<th
										><span class="header"
											>${this.cell(0,r+1,c(a.seriesName,{number:r+1}),s?.series===r&&s.point===void 0)}${i&&t.length>1?this.removeButton(a.removeSeries,{kind:"remove-series",series:r}):d}</span
										></th
									>`)}</tr
						></thead
					><tbody
						>${e.map((o,r)=>n`<tr
									><th class="category"
										><span class="header"
											>${this.cell(r+1,0,c(a.categoryLabel,{number:r+1}),!1)}${i&&e.length>1?this.removeButton(a.removeCategory,{kind:"remove-category",category:r}):d}</span
										></th
									>${t.map((l,f)=>n`<td
												>${this.cell(r+1,f+1,c(a.valueCell,{name:l.name,number:r+1}),s?.series===f&&s.point===r)}</td
											>`)}</tr
								>`)}</tbody
					></table
				></div
			><div class="status" role="status">${this.invalid?a.invalidNumber:""}</div>`}},L=u("office-ui-chart-data-sheet",()=>K);export{w as a,L as b};
