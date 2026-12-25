import{a as b}from"./ENMIENNU.js";import{a as k}from"./JEHN3IFY.js";import{g as $,i as u,k as y,l as v,o as w}from"./Y7QWONCA.js";import{b as s,f as n}from"./5C7XULRA.js";var T={heading:"Comments",list:"Comments",close:"Close comments",newComment:"New comment",add:"Add comment",reply:"Reply",resolve:"Resolve",reopen:"Reopen",resolved:"Resolved",edit:"Edit",save:"Save",cancel:"Cancel",delete:"Delete",edited:"Edited",empty:"No comments"};function C(t){let e=t.trim().split(/\s+/).filter(Boolean);return(e.length>1?[e[0],e.at(-1)]:e).map(i=>[...i][0]??"").join("").toLocaleUpperCase()}function R(t,e){if(!t)return"";if(!/^\d{4}-\d{2}-\d{2}/.test(t))return t;let i=new Date(t);if(Number.isNaN(i.getTime()))return t;try{return new Intl.DateTimeFormat(e,{dateStyle:"medium",timeStyle:"short"}).format(i)}catch{return t}}var I=`:host {
	--_card: var(--_office-look-cards) var(--office-background);
	box-sizing: border-box;
	display: flex;
	flex-direction: column;
	gap: var(--office-space-2);
	width: var(--office-comments-pane-width);
	padding: var(--office-space-2-5) var(--office-space-3);
	overflow-y: auto;
	border: var(--_office-look-card-edge, 0);
	border-inline-start: var(
		--_office-look-card-edge,
		var(--office-border-width) solid var(--office-border)
	);
	border-radius: var(--_office-look-surface-radius, 0);
	box-shadow: var(--_office-look-card-shadow, none);
	background: var(--_card, var(--office-surface));
	color: var(--office-foreground);
	font: var(--office-font-size-sm) / var(--office-line-height) var(--office-font);
}
:host([hidden]) {
	display: none;
}
:host([list-only]) {
	width: auto;
	padding: 0;
	border: 0;
	border-radius: 0;
	box-shadow: none;
	background: transparent;
}
.header {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--office-space-2);
}
h2 {
	margin: 0;
	font-size: var(--office-font-size);
	font-weight: var(--office-font-weight-bold);
}
.composer,
.reply,
.edit {
	display: flex;
	flex-direction: column;
	align-items: flex-start;
	gap: var(--office-space-1);
}
textarea {
	box-sizing: border-box;
	width: 100%;
	min-height: var(--office-control-height-lg);
	resize: vertical;
	padding: var(--office-space-1) var(--office-space-1-5);
	font: inherit;
	color: inherit;
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius-sm);
	background: var(--office-background);
}
button {
	min-height: var(--office-input-height);
	padding: var(--office-space-0) var(--office-space-2);
	font: inherit;
	color: inherit;
	cursor: pointer;
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius-sm);
	background: var(--office-background);
}
button:disabled,
textarea:disabled {
	opacity: 0.5;
	cursor: default;
}
.threads {
	display: flex;
	flex-direction: column;
	gap: var(--office-space-2);
}
.thread {
	display: flex;
	flex-direction: column;
	gap: var(--office-space-1-5);
	padding: var(--office-space-2);
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius);
	background: var(--office-background);
	cursor: pointer;
}
.thread[aria-current='true'] {
	border-color: var(--office-accent);
	box-shadow: inset var(--office-border-width-thick) 0 0 var(--office-accent);
}
.thread[data-resolved='true'] {
	opacity: 0.65;
}
.anchor {
	display: flex;
	align-items: center;
	gap: var(--office-space-1-5);
	color: var(--office-muted-foreground);
	font-size: var(--office-font-size-xs);
}
.anchor-label {
	font-weight: var(--office-font-weight-medium);
}
.badge {
	padding: 0 var(--office-space-1);
	border-radius: var(--office-radius-full);
	background: var(--office-selected);
}
.comment {
	display: flex;
	flex-direction: column;
	gap: var(--office-space-1);
	cursor: auto;
}
.comment.reply {
	margin-inline-start: var(--office-space-3);
	padding-inline-start: var(--office-space-2);
	border-inline-start: var(--office-border-width) solid var(--office-border);
}
.meta {
	display: flex;
	align-items: center;
	gap: var(--office-space-1-5);
	min-width: 0;
	color: var(--office-muted-foreground);
	font-size: var(--office-font-size-xs);
}
.avatar {
	display: inline-grid;
	flex: none;
	place-items: center;
	width: var(--office-comment-avatar-size);
	height: var(--office-comment-avatar-size);
	border-radius: 50%;
	background: var(--office-accent);
	color: var(--office-accent-foreground);
	font-size: var(--office-font-size-2xs);
	font-weight: var(--office-font-weight-bold);
}
.author {
	overflow: hidden;
	color: var(--office-foreground);
	font-weight: var(--office-font-weight-medium);
	text-overflow: ellipsis;
	white-space: nowrap;
}
time {
	margin-inline-start: auto;
	white-space: nowrap;
}
.text {
	margin: 0;
	white-space: pre-wrap;
	overflow-wrap: anywhere;
}
.content {
	overflow-x: auto;
}
.content img {
	max-width: 100%;
	height: auto;
}
.content table {
	border-collapse: collapse;
}
.content td {
	padding: var(--office-space-1);
	border: var(--office-border-width) solid var(--office-border);
	vertical-align: top;
}
.object {
	padding: 0 var(--office-space-1);
	border: var(--office-border-width) dashed var(--office-border);
	color: var(--office-muted-foreground);
}
u.underline-double {
	text-decoration-style: double;
}
u.underline-dotted {
	text-decoration-style: dotted;
}
u.underline-dashed {
	text-decoration-style: dashed;
}
u.underline-wavy {
	text-decoration-style: wavy;
}
.mention {
	color: var(--office-accent, #0f6cbd);
	font-weight: var(--office-font-weight-medium);
}
mark.match {
	background: var(--office-accent);
	color: var(--office-accent-foreground);
}
.format {
	display: flex;
	gap: var(--office-space-1);
}
.format button {
	min-width: var(--office-input-height);
}
.format button[aria-pressed='true'] {
	background: var(--office-selected);
	border-color: var(--office-accent);
}
.link {
	display: flex;
	flex-wrap: wrap;
	gap: var(--office-space-1);
	width: 100%;
}
.link input {
	box-sizing: border-box;
	flex: 1 1 100%;
	min-width: 0;
	min-height: var(--office-input-height);
	padding: var(--office-space-0) var(--office-space-1-5);
	font: inherit;
	color: inherit;
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius-sm);
	background: var(--office-background);
}
.preview {
	box-sizing: border-box;
	width: 100%;
	padding: var(--office-space-1) var(--office-space-1-5);
	border-inline-start: var(--office-border-width-thick) solid var(--office-border);
}
.text a {
	color: var(--office-accent);
}
.actions {
	display: flex;
	flex-wrap: wrap;
	gap: var(--office-space-1);
}
.empty {
	margin: 0;
	color: var(--office-muted-foreground);
}
.thread:focus-visible,
textarea:focus-visible,
input:focus-visible,
button:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: calc(var(--office-focus-offset) / 2);
}
@media (forced-colors: active) {
	.thread[aria-current='true'] {
		border-color: Highlight;
	}
	.format button[aria-pressed='true'] {
		outline: var(--office-border-width-thick) solid Highlight;
	}
	mark.match {
		forced-color-adjust: none;
		background: Highlight;
		color: HighlightText;
	}
}

/* See theme.ts. */
@media (forced-colors: active) {
	.avatar {
		forced-color-adjust: none;
		border-color: Highlight;
		background: Highlight;
		color: HighlightText;
	}
}
`,S=(t,e)=>(e??[]).filter(i=>Number.isFinite(i.start)&&Number.isFinite(i.length)&&i.length>0&&i.start>=0&&i.start+i.length<=t.length).sort((i,r)=>i.start-r.start);function U(t,e){let i=String(t??""),r=[],a=0;for(let o of S(i,e))o.start<a||(o.start>a&&r.push({kind:"text",text:i.slice(a,o.start)}),r.push({kind:"mention",text:i.slice(o.start,o.start+o.length),...o.id!==void 0?{id:o.id}:{},...o.name!==void 0?{name:o.name}:{}}),a=o.start+o.length);return a<i.length&&r.push({kind:"text",text:i.slice(a)}),r}function O(t,e){let i=String(t??""),r=Math.max(0,Math.min(e,i.length));for(let a=r-1;a>=0;a-=1){let o=i[a];if(o==="@")return a>0&&!/\s/u.test(i[a-1])?null:{query:i.slice(a+1,r).toLowerCase(),start:a};if(/\s/u.test(o))return null}return null}function K(t,e,i,r){let a=String(t??""),o=Math.max(0,Math.min(i,a.length)),d=O(a,o),c=d?d.start:o,l=o,p=`@${r.name}`,E=p.length+1-(l-c),m=(e??[]).filter(h=>h.start>=l||h.start+h.length<=c).map(h=>h.start>=l?{...h,start:h.start+E}:h);return m.push({start:c,length:p.length,id:r.id,name:r.name}),m.sort((h,D)=>h.start-D.start),{text:`${a.slice(0,c)}${p} ${a.slice(l)}`,mentions:m,caret:c+p.length+1}}function N(t){return t(`
`),n}var A=(t="")=>/^[\w\s#%.,()/+-]+$/u.test(t)?`background-color:${t}`:n,x="new",f="edit",g=t=>`reply:${t}`,q=new Set(["BUTTON","TEXTAREA","INPUT","A","SELECT"]),B=class extends w{static styles=y(I);static properties={threads:{attribute:!1},activeThreadId:{attribute:"active-thread-id",type:String},highlight:{attribute:!1},readOnly:{attribute:"read-only",...v},listOnly:{attribute:"list-only",...v},closable:v,addDisabled:{attribute:"add-disabled",...v},currentAuthor:{attribute:"current-author",type:String},canResolve:{attribute:!1},canDelete:{attribute:!1},checkEdit:{attribute:!1},checkLink:{attribute:!1},labels:{attribute:!1},classNames:{attribute:!1},locale:{type:String}};focusedId;editing;drafts=new Map;formatTools;editProblem;constructor(){super(),this.threads=[],this.activeThreadId=null,this.highlight=null,this.readOnly=!1,this.listOnly=!1,this.closable=!1,this.addDisabled=!1,this.currentAuthor=null,this.canResolve=null,this.canDelete=null,this.checkEdit=null,this.checkLink=null,this.labels={},this.classNames={},this.locale=null}get text(){return{...T,...this.labels}}get locked(){return u(this.readOnly)}get rovingId(){let t=this.threads.map(e=>e.id);return this.focusedId&&t.includes(this.focusedId)?this.focusedId:this.activeThreadId&&t.includes(this.activeThreadId)?this.activeThreadId:t[0]}card(t){return t===void 0?null:[...this.renderRoot.querySelectorAll(".thread")].find(e=>e.dataset.threadId===t)??null}focus(t){let e=this.card(this.rovingId)??this.renderRoot.querySelector("textarea");e?e.focus(t):super.focus(t)}revealHighlight(){this.renderRoot.querySelector("mark.match")?.scrollIntoView?.({block:"nearest"})}focusComposer(){this.renderRoot.querySelector("textarea.new")?.focus()}submitNew(){if(u(this.addDisabled))return;let t=this.takeDraft(x);t&&this.fire("comment-add",t)}submitReply(t){let e=this.takeDraft(g(t));e&&this.fire("comment-reply",{threadId:t,...e})}box(t){let e=t.startsWith(g(""))?t.slice(g("").length):void 0;return e!==void 0?this.card(e)?.querySelector("textarea.reply-box")??null:this.renderRoot.querySelector(t===x?"textarea.new":"textarea.edit-box")}get editBox(){return this.box(f)}takeDraft(t){let e=this.box(t),i=e?.value.trim();if(!e||!i||this.locked)return;let r=this.drafts.get(t)?.trimmed;return e.value="",this.drafts.delete(t),this.shadowRoot?.activeElement===e&&this.openDraft(t),this.requestUpdate(),{text:i,...r&&{runs:r}}}async openDraft(t){if(!this.text.formats||this.locked||this.drafts.has(t))return;try{this.formatTools??=await import("./7BA7YPDM.js")}catch{return}let e=this.box(t);if(!e||this.drafts.has(t))return;for(let r of this.drafts.keys())r!==f&&!this.box(r)?.value&&this.drafts.delete(r);let i=new this.formatTools.CommentFormatEdit("");i.catchUp(e.value),this.drafts.set(t,i),this.requestUpdate()}startEdit(t){let{id:e,author:i,text:r,displayRuns:a}=t,o={id:e,author:i,text:r,...a&&{displayRuns:a}};this.editing=o,this.editProblem=void 0,this.drafts.delete(f),this.text.formats&&!t.mentions?.length&&import("./7BA7YPDM.js").then(d=>{if(this.editing!==o)return;this.formatTools=d;let c=new d.CommentFormatEdit(r,a);this.drafts.set(f,c);let l=this.editBox;l&&c.catchUp(l.value),this.requestUpdate()},()=>{}),this.requestUpdate(),this.editBox?.focus()}stopEdit(){this.editing=void 0,this.drafts.delete(f),this.editProblem=void 0,this.requestUpdate()}editConflict(t){return!!this.text.editConflict&&this.editing?.id===t.id&&(this.editing.text!==t.text||!!this.text.formats&&JSON.stringify(this.editing.displayRuns)!==JSON.stringify(t.displayRuns)||this.editing.author!==t.author||t.author!==this.currentAuthor||!!t.textReadOnly)}saveEdit(t,e){if(this.editConflict(e)||e.textReadOnly||e.author!==this.currentAuthor)return;let i=this.editBox?.value;if(!i?.trim())return;let r=this.drafts.get(f),a=r?.changed?r.runs:void 0;if(this.editProblem=i===e.text?void 0:this.checkEdit?.(e,i),this.editProblem)return this.requestUpdate();this.stopEdit(),!(i===e.text&&!a||this.locked)&&this.fire("comment-edit",{threadId:t.id,commentId:e.id,text:i,...a&&{runs:a}})}onBoxKey(t,e){t.key==="Enter"&&(t.ctrlKey||t.metaKey)&&!t.isComposing&&(t.preventDefault(),e())}travel(t,e){let i=this.box(t),r=this.drafts.get(t)?.travel(e);!i||!r||(i.value!==r.text&&(i.value=r.text),i.setSelectionRange(r.from,r.to),this.requestUpdate())}onFormatKey(t,e){let i=this.drafts.get(e),r=this.box(e);if(!i||!r||!this.formatTools)return!1;let a=this.formatTools.formatOfKey(t),o=this.formatTools.undoOfKey(t);return!a&&o===void 0?!1:(t.preventDefault(),t.stopPropagation(),a?i.toggle(a,r.selectionStart,r.selectionEnd):this.travel(e,o),this.requestUpdate(),!0)}onEditKey(t,e,i){if(!this.onFormatKey(t,f)){if(t.key!=="Escape")return this.onBoxKey(t,()=>this.saveEdit(e,i));t.preventDefault(),t.stopPropagation(),this.stopEdit()}}select(t){this.focusedId=t,this.requestUpdate(),this.fire("thread-select",{threadId:t})}onThreadClick(t,e){t.composedPath().some(i=>i instanceof HTMLElement&&q.has(i.tagName))||this.select(e)}onListKey(t){let e=t.composedPath()[0];if(!(e instanceof HTMLElement)||!e.classList.contains("thread"))return;let i=this.threads.map(o=>o.id),r=i.indexOf(e.dataset.threadId??"");if(r<0)return;let a={ArrowDown:Math.min(r+1,i.length-1),ArrowUp:Math.max(r-1,0),Home:0,End:i.length-1}[t.key];a!==void 0?(t.preventDefault(),this.focusedId=i[a],this.requestUpdate(),this.card(this.focusedId)?.focus()):(t.key==="Enter"||t.key===" ")&&(t.preventDefault(),this.select(i[r]))}renderActions(t,e,i){if(u(this.listOnly))return n;let r=this.text,a=this.locked,o=!!this.currentAuthor&&e.author===this.currentAuthor&&!e.textReadOnly,d=t.id,c=t.resolved?"reopen":"resolve",l=i&&(this.canResolve?.(t)??!0),p=this.canDelete?.(t,e)??!0;return s`<div class="actions"
			>${l?s`<button type="button" data-action=${c} ?disabled=${a} @click=${()=>t.resolved?this.fire("thread-reopen",{threadId:d}):this.fire("thread-resolve",{threadId:d})}>${t.resolved?r.reopen:r.resolve}</button>`:n}${o&&this.editing?.id!==e.id?s`<button type="button" data-action="edit" ?disabled=${a} @click=${()=>this.startEdit(e)}>${r.edit}</button>`:n}${p?s`<button
							type="button"
							data-action="delete"
							?disabled=${a}
							@click=${()=>this.fire("comment-delete",{threadId:d,commentId:e.id})}
							>${r.delete}</button
						>`:n}</div
		>`}renderRun(t,e){let i=e(t.text);return t.bold&&(i=s`<strong>${i}</strong>`),t.italic&&(i=s`<em>${i}</em>`),t.underline&&(i=s`<u class=${b(t.underlineStyle&&`underline-${t.underlineStyle}`)}
				>${i}</u
			>`),t.strike&&(i=s`<s>${i}</s>`),t.verticalAlign==="subscript"&&(i=s`<sub>${i}</sub>`),t.verticalAlign==="superscript"&&(i=s`<sup>${i}</sup>`),t.link&&(i=s`<a href=${t.link} target="_blank" rel="noopener noreferrer">${i}</a>`),i}renderBlocks(t,e){return t.map(i=>i.kind==="table"?s`<table
						><tbody
							>${i.rows.map(r=>s`<tr>${r.map(a=>s`<td>${this.renderBlocks(a,e)}</td>`)}</tr>`)}</tbody
						></table
					>`:s`<p class="text"
						>${i.items.map(r=>{if(!("picture"in r))return this.renderRun(r,e);let{url:a,alt:o,widthPx:d,heightPx:c}=r.picture;return a?s`<img src=${a} alt=${o} width=${d} height=${c} />`:s`<span class="object" role="img" aria-label=${o}>${o}</span>`})}${N(e)}</p
					>`)}marked(t,e,i){let r=this.highlight;if(r?.commentId!==t.id)return e;let a=Math.max(r.start-i,0),o=Math.min(r.start+r.length-i,e.length);return a>=o?e:[e.slice(0,a),s`<mark class="match">${e.slice(a,o)}</mark>`,e.slice(o)]}marker(t){let e=0;return i=>{let r=this.marked(t,i,e);return e+=i.length,r}}commentBody(t){let e=this.marker(t);return!t.mentions?.length&&t.displayRuns?.map(i=>i.text).join("")===t.text?t.displayRuns.map(i=>this.renderRun(i,e)):t.mentions?.length?U(t.text,t.mentions).map(i=>i.kind==="mention"?s`<span class="mention" data-mention="">${e(i.text)}</span>`:e(i.text)):e(t.text)}controlsOf(t){let{formats:e}=this.text,i=this.drafts.get(t);if(!(!i||!e||this.locked))return this.formatTools?.formatControls(i,e,()=>this.box(t),()=>this.requestUpdate(),({link:r,...a})=>this.renderRun(r?{...a,underline:!0}:a,o=>o),this.checkLink??void 0)}onDraftInput(t,e){let i=t.target;this.drafts.get(e)?.retype(i.value,i.selectionEnd,t.isComposing),this.onDraftMove(e)}onDraftUndo(t,e){let i=t.inputType==="historyUndo";!this.drafts.has(e)||!i&&t.inputType!=="historyRedo"||(t.preventDefault(),this.travel(e,i))}onDraftMove(t){this.drafts.has(t)&&this.requestUpdate()}renderDraftBox(t,e,i,r){let a=this.controlsOf(t),o=()=>this.onDraftMove(t);return s`${a?.toolbar??n}<textarea
				class=${e}
				aria-label=${i}
				placeholder=${i}
				?disabled=${this.locked}
				@focus=${()=>this.openDraft(t)}
				@input=${d=>this.onDraftInput(d,t)}
				@beforeinput=${d=>this.onDraftUndo(d,t)}
				@compositionend=${()=>this.drafts.get(t)?.settle()}
				@select=${o}
				@keyup=${o}
				@click=${o}
				@keydown=${d=>this.onFormatKey(d,t)||this.onBoxKey(d,r)}
			></textarea
			>${a?.preview??n}`}renderComment(t,e,i){let r=this.text,a=R(e.created,this.locale??void 0),o=this.editing?.id===e.id?this.controlsOf(f):void 0,d=()=>this.onDraftMove(f),c=this.editing?.id===e.id&&!this.locked?s`<div class="edit"
						>${o?.toolbar??n}<textarea
							class="edit-box"
							aria-label=${r.edit}
							.value=${r.editConflict?this.editing.text:e.text}
							@input=${l=>this.onDraftInput(l,f)}
							@beforeinput=${l=>this.onDraftUndo(l,f)}
							@compositionend=${()=>this.drafts.get(f)?.settle()}
							@select=${d}
							@keyup=${d}
							@click=${d}
							@keydown=${l=>this.onEditKey(l,t,e)}
						></textarea
						>${o?.preview??n}${this.editConflict(e)?s`<div role="alert">${r.editConflict}</div>`:this.editProblem?s`<div role="alert">${this.editProblem}</div>`:n}<div
							class="actions"
							><button
								type="button"
								data-action="save"
								?disabled=${this.editConflict(e)}
								@click=${()=>this.saveEdit(t,e)}
								>${r.save}</button
							><button type="button" data-action="cancel" @click=${()=>this.stopEdit()}
								>${r.cancel}</button
							></div
						></div
					>`:e.content?s`<div class="content"
							>${this.renderBlocks(e.content,this.marker(e))}</div
						>`:s`<p class="text">${this.commentBody(e)}</p>`;return s`<div
			class="comment ${i?"root":"reply"} ${this.classNames.comment??""}"
			data-comment-id=${e.id}
			data-resolved=${String(t.resolved)}
			><div class="meta"
				><span class="avatar" aria-hidden="true" style=${A(e.color)}
					>${e.initials||C(e.author)}</span
				><span class="author">${e.author}</span
				>${a?s`<time datetime=${b(e.created)}>${a}</time>`:n}${e.edited?s`<span class="edited">${r.edited}</span>`:n}</div
			>${c}${this.renderActions(t,e,i)}</div
		>`}renderThread(t,e){let i=this.text,[r,...a]=t.comments,o=t.resolved&&i.resolved,d=t.anchorLabel||o?s`<div class="anchor"
						>${t.anchorLabel?s`<span class="anchor-label">${t.anchorLabel}</span>`:n}${o?s`<span class="badge">${i.resolved}</span>`:n}</div
					>`:n,c=u(this.listOnly)?n:s`<div class="reply">
					${this.renderDraftBox(g(t.id),"reply-box",i.reply,()=>this.submitReply(t.id))}<button
						type="button"
						data-action="reply"
						?disabled=${this.locked}
						@click=${()=>this.submitReply(t.id)}
						>${i.reply}</button
					></div
				>`;return s`<article
			role="listitem"
			class="thread ${this.classNames.thread??""}"
			data-thread-id=${t.id}
			data-resolved=${String(t.resolved)}
			aria-current=${b(t.id===this.activeThreadId?"true":void 0)}
			tabindex=${t.id===e?"0":"-1"}
			@click=${l=>this.onThreadClick(l,t.id)}
			>${d}${r?this.renderComment(t,r,!0):n}${a.map(l=>this.renderComment(t,l,!1))}${c}</article
		>`}render(){let t=this.text,e=u(this.closable),i=t.heading||e?s`<div class="header"
						>${t.heading?s`<h2>${t.heading}</h2>`:n}${e?s`<button type="button" class="close" data-action="close" aria-label=${t.close} @click=${()=>this.fire("comments-close",{})}>${t.close}</button>`:n}</div
					>`:n,r=u(this.listOnly)?n:s`<div class="composer">
					${this.renderDraftBox(x,"new",t.newComment,()=>this.submitNew())}<button
						type="button"
						data-action="add"
						?disabled=${this.locked||u(this.addDisabled)}
						@click=${()=>this.submitNew()}
						>${t.add}</button
					></div
				>`,a=this.rovingId,o=this.threads.length?s`<div class="threads" role="list" aria-label=${t.list} @keydown=${this.onListKey}
					>${k(this.threads,d=>d.id,d=>this.renderThread(d,a))}</div
				>`:s`<p class="empty">${t.empty}</p>`;return s`${i}${r}${o}`}},_=$("office-ui-comments-pane",()=>B);export{O as a,K as b,B as c,_ as d};
