import{a as L,b as M}from"./CXDWRBNF.js";import{a as b,c as A}from"./Y7JG5TWK.js";import"./7EF7TCKR.js";import{h as R}from"./LQT7J3TJ.js";import{g as O}from"./2BM6P2OY.js";import"./5TS5OXTT.js";import{a as E}from"./RU4CZU7U.js";import{e as F,g as w,z as $}from"./KJM4IYMK.js";import{b as d,f as g}from"./5C7XULRA.js";import{c as N}from"./VLHGUYIN.js";import"./GTXINLME.js";var D={"remote-keeps-changing":"issueKeepsChanging","merge-failed":"issueFailed","invalid-merge-result":"issueFailed","file-format-changed":"issueFormat"},Y={changed:"partChanged",added:"partAdded",removed:"partRemoved"};function U(e,{t}){if(e.startsWith("unsupported-merge-kind:"))return t("issueNoMerger");let o=Object.hasOwn(D,e)?D[e]:void 0;return o?t(o):e}function I(e,t,o){let{t:i}=o,r=(a,n)=>n.length?d`<p>${i(a)}</p>
					<ul>
						${n.map(s=>d`<li>${s}</li>`)}
					</ul>`:g,l=a=>a.map(({name:n,change:s})=>d`<code dir="ltr">${i(Y[s],{name:n})}</code>`),c=r("why",e.map(a=>U(a,o)));return t?t==="failed"?d`${c}<p>${i("compareFailed")}</p>`:d`${c}${t.remote.length?r("changedRemote",l(t.remote)):d`<p>${i("sameContent")}</p>`}${r("changedLocal",l(t.local))}${r("changedBoth",l(t.both))}`:d`${c}<p>${i("loading")}</p>`}var W=`/* The save conflict dialog on top of the message dialog's sheet: actions with an explanation each,
   then the list of changes between a fixed heading and a fixed row of buttons. */
dialog.box {
	width: min(calc(100vw - 2 * var(--office-space-4)), 44rem);
	scroll-padding-block: var(--office-space-6) 6rem;
}
.conflict,
.explanation,
.choices,
.details {
	display: flex;
	flex-direction: column;
	gap: var(--office-space-3);
	min-width: 0;
}
h2:focus {
	outline: none;
}
p {
	margin: 0;
	overflow-wrap: anywhere;
}
.explanation {
	gap: var(--office-space-1-5);
}
.problem {
	padding: var(--office-space-2) var(--office-space-3);
	border-inline-start: var(--office-border-width-thick) solid var(--office-notice-accent);
	background: var(--office-notice-background);
	color: var(--office-notice-foreground);
}
.problem:empty {
	display: none;
}
button:disabled {
	opacity: 0.55;
	cursor: default;
}
.choices {
	gap: var(--office-space-2);
}
.choice {
	display: flex;
	flex-direction: column;
	gap: var(--office-space-1);
	width: 100%;
	padding: var(--office-space-2-5) var(--office-space-3-5);
	text-align: start;
	line-height: var(--office-line-height);
}
.choice span {
	font-weight: 400;
}
.downloads,
.bulk {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--office-space-2);
}
.disclosure {
	align-self: flex-start;
	min-width: 0;
	border-color: transparent;
	background: none;
	color: var(--office-accent-ink);
}
.disclosure::before {
	display: inline-block;
	margin-inline-end: var(--office-space-1-5);
	content: '\\25B8' / '';
}
.disclosure:dir(rtl)::before {
	content: '\\25C2' / '';
}
.disclosure[aria-expanded='true']::before {
	content: '\\25BE' / '';
}
.details ul {
	margin: var(--office-space-1) 0 var(--office-space-3);
	padding-inline-start: var(--office-space-5);
}
code {
	font-size: var(--office-font-size-sm);
	overflow-wrap: anywhere;
}
.overlaps {
	display: flex;
	flex-direction: column;
	gap: var(--office-space-4);
	margin: 0;
	padding: 0;
	list-style: none;
}
/* Up to 500 changes: only those near the visible part are laid out and painted. */
.overlaps > li {
	content-visibility: auto;
	contain-intrinsic-size: auto 14rem;
}
fieldset {
	display: grid;
	grid-template-columns: repeat(2, minmax(0, 1fr));
	gap: var(--office-space-2);
	min-width: 0;
	margin: 0;
	padding: var(--office-space-3);
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius-md);
}
legend {
	padding-inline: var(--office-space-1);
	font-weight: 600;
	overflow-wrap: anywhere;
}
fieldset > p,
fieldset > div {
	grid-column: 1 / -1;
}
.version {
	display: flex;
	flex-direction: column;
	gap: var(--office-space-1);
	min-width: 0;
	padding: var(--office-space-2) var(--office-space-3);
	border-radius: var(--office-radius-sm);
	background: var(--office-surface);
}
.option {
	position: relative;
	padding-inline-start: var(--office-space-6);
	border: var(--office-border-width) solid var(--office-border);
	background: none;
	cursor: pointer;
}
.option:has(input:checked) {
	border-color: var(--office-accent);
	background: var(--office-selected);
}
.option input {
	position: absolute;
	inset-block-start: var(--office-space-2);
	inset-inline-start: var(--office-space-1);
	width: var(--office-space-4);
	min-height: 0;
	height: var(--office-space-4);
	margin: 0;
	padding: 0;
	accent-color: var(--office-accent);
}
.excerpt {
	white-space: pre-wrap;
	overflow-wrap: anywhere;
}
.muted {
	color: var(--office-muted-foreground);
	font-size: var(--office-font-size-sm);
}
.footer {
	position: sticky;
	inset-block-end: 0;
	align-items: center;
	margin: 0 calc(-1 * var(--office-space-5)) calc(-1 * var(--office-space-5));
	padding: var(--office-space-3) var(--office-space-5);
	border-block-start: var(--office-border-width) solid var(--office-border);
	background: var(--office-popover);
}
.progress {
	margin-inline-end: auto;
	font-variant-numeric: tabular-nums;
}
@media (max-width: 40rem) {
	fieldset {
		grid-template-columns: minmax(0, 1fr);
	}
	.footer button {
		flex: 1 1 auto;
	}
	.progress {
		flex: 1 0 100%;
	}
}
@media (forced-colors: active) {
	.option:has(input:checked) {
		border-color: Highlight;
		outline: var(--office-border-width) solid Highlight;
	}
	.footer {
		background: Canvas;
	}
	button:disabled {
		border-color: GrayText;
		color: GrayText;
		opacity: 1;
	}
	.disclosure {
		border-color: ButtonText;
	}
}
`,B=["mine","theirs"];function _(e,t={}){return Object.fromEntries(e.filter(({id:o})=>Object.hasOwn(t,o)&&B.includes(t[o])).map(({id:o})=>[o,t[o]]))}function q(e,t,o){let i=e.flatMap(({id:r},l)=>t[r]?[]:[l]);return i.find(r=>r>o)??i[0]??-1}var G=({kind:e,mine:t})=>e==="removed"?t?"removedTheirs":"removedMine":e;function P(e,{t}){if(!e)return d`<span class="muted">${t("nothing")}</span>`;let o=e.text.replaceAll("\uFFFC",t("object")),i=e.details??[];return d`${o.trim()?d`<bdi class="excerpt" lang="">${o}</bdi>`:d`<span class="muted">${t("noText")}</span>`}${i.length?d`<span class="muted"
					>${t("details")}: ${i.map(r=>d`<code dir="ltr">${r}</code> `)}</span
				>`:g}${e.truncated?d`<span class="muted">${t("truncated")}</span>`:g}`}function K({overlaps:e,choices:t,text:o,uid:i,choose:r}){let{t:l}=o,c=(a,n,s)=>d`<label class="version option"
			><input
				type="radio"
				name="${i}-${n}"
				value=${s}
				.checked=${t[a.id]===s}
				@change=${()=>r(a,s)}
			/><strong>${l(s)}</strong>${P(a[s],o)}</label
		>`;return d`<ol class="overlaps">
		${e.map((a,n)=>d`<li data-overlap=${n}>
					<fieldset aria-describedby="${i}-${n}-why">
						<legend>${o.place(a.place)||a.where}</legend>
						<p class="muted" id="${i}-${n}-why">${l(G(a))}</p>
						${a.base?d`<div class="version"
										><strong>${l("before")}</strong>${P(a.base,o)}</div
									>`:g}
						${B.map(s=>c(a,n,s))}
					</fieldset>
				</li>`)}
	</ol>`}var x={};E(x,{places:()=>J,terms:()=>Z,ui:()=>V});var V={storage:"cloud storage",title:"Resolve conflicts",introOverlaps:"Some of your changes in {file} conflict with changes by others. Your other changes are combined with theirs when you save.",introWhole:"Your changes in {file} could not be combined with the newer version in {provider}.",keptOpen:"Nothing has been saved to {provider} yet. Your changes are still in the open document.",keptDevice:"Nothing has been saved to {provider} yet. Your changes are kept on this device.",formatChanged:"The file in {provider} now has a different format. Save a copy to keep your changes.",choose:"Choose for each change",chooseHint:"See both versions of every conflicting change and pick one.",copy:"Save a copy",copyHint:"Saves your version as a new file and leaves the file in {provider} as it is.",latest:"Discard my changes and open the latest version",latestHintDownload:"Your version is downloaded first, so nothing is lost.",latestHintLibrary:"Your version is kept as a separate file in your library.",downloads:"Download",downloadMine:"My version",downloadLatest:"Latest version",downloadAll:"All versions (.zip)",cancel:"Keep editing",archiveFailed:"The versions could not be put into one file. Download them one at a time.",downloadFailed:"The download could not be started.",copyFailed:"The copy could not be saved.",latestFailed:"The latest version could not be opened. Your changes are still in the document.",inspect:"Details",loading:"Loading...",why:"Why the changes were not combined:",changedRemote:"Changed in {provider} since you opened the file:",changedLocal:"Changed by you:",changedBoth:"Changed in both:",sameContent:"The newer version has the same content as the one you opened.",compareFailed:"The versions could not be compared.",partChanged:"{name} (changed)",partAdded:"{name} (added)",partRemoved:"{name} (removed)",issueKeepsChanging:"The file kept changing while your changes were being saved.",issueFailed:"Combining the versions failed.",issueFormat:"The file changed to another format.",issueNoMerger:"Files of this kind cannot be combined here.",note:"Pick a version for each conflict. The version you pick is used there as a whole; all other changes of both versions are kept.",again:"The file in {provider} has changed again. Your choices for conflicts that stayed the same are still selected.",failed:"Your choices could not be combined safely. Nothing was saved to {provider}. Choose a whole version instead.",more:"These changes also need a choice before anything is saved.",saveFailed:"The save failed. Your choices are kept, so you can try again.",editedMeanwhile:"You edited the document after this save started. Save again before you discard your changes.",restMine:"Use my changes for the remaining conflicts",restTheirs:"Use changes by others for the remaining conflicts",clear:"Clear choices",next:"Next conflict to resolve",apply:"Apply and save",back:"Back",progress:"{n} of {total} resolved",before:"Before",mine:"My changes",theirs:"Changes by others",edited:"Both versions changed this.",added:"Both versions added something here.",removedMine:"You removed this; the other version changed it.",removedTheirs:"The other version removed this; you changed it.",nothing:"Not there",noText:"No text",object:"[object]",details:"Differences in formatting and properties",truncated:"Not everything is shown.",shown:"Changes by others were combined with yours and are now shown.",notShown:"Your changes were saved together with changes by others. Save again to show those here.",close:"Close",separator:", "},J={paragraph:["Paragraph","Paragraph {n}","Paragraphs {n} to {to}"],section:["Section","Section {n}","Sections {n} to {to}"],style:"Style",table:["Table","Table {n}","Tables {n} to {to}"],row:["Row","Row {n}","Rows {n} to {to}"],column:["Column","Column {n}","Columns {n} to {to}"],header:["Header","Header {n}","Headers {n} to {to}"],footer:["Footer","Footer {n}","Footers {n} to {to}"],footnote:["Footnote","Footnote {n}","Footnotes {n} to {to}"],endnote:["Endnote","Endnote {n}","Endnotes {n} to {to}"],comment:["Comment","Comment {n}","Comments {n} to {to}"],slide:["Slide","Slide {n}","Slides {n} to {to}"],notes:["Notes","Notes of slide {n}","Notes of slides {n} to {to}"],layout:["Slide layout","Slide layout {n}","Slide layouts {n} to {to}"],master:["Slide master","Slide master {n}","Slide masters {n} to {to}"],page:["Page","Page {n}","Pages {n} to {to}"],shape:["Shape","Shape {n}","Shapes {n} to {to}"],sheet:["Sheet","Sheet {n}","Sheets {n} to {to}"],cell:"Cell",note:["Note","Note {n}","Notes {n} to {to}"],text:"Text",position:"Position and size",format:"Formatting",cells:"Cells",rows:["Rows","Row {n}","Rows {n} to {to}"],columns:["Columns","Column {n}","Columns {n} to {to}"],filter:"Filter",validation:"Data validation",conditionalFormatting:"Conditional formatting",definedName:"Name",thread:["Comment thread","Comment thread {n}","Comment threads {n} to {to}"],connection:["Connection","Connection {n}","Connections {n} to {to}"],data:"Data",chart:["Chart","Chart {n}","Charts {n} to {to}"],smartArt:["SmartArt graphic","SmartArt graphic {n}","SmartArt graphics {n} to {to}"],picture:["Picture","Picture {n}","Pictures {n} to {to}"],object:["Object","Object {n}","Objects {n} to {to}"],macros:"Macros",ribbon:"Custom ribbon",settings:"Settings",document:"Whole document"},Z={"page setup":"Page setup","page breaks":"Page breaks",protection:"Protection",visibility:"Visibility","tab color":"Tab color","default size":"Default row height and column width",view:"View","custom views":"Custom views",scenarios:"Scenarios","data tables":"Data tables",calculation:"Calculation","date system":"Date system",theme:"Theme",colors:"Colors",title:"Title",subject:"Subject",author:"Author",tags:"Tags",comments:"Comments",category:"Category",status:"Status",language:"Language",company:"Company",manager:"Manager","hyperlink base":"Hyperlink base","custom properties":"Custom properties",name:"Name","sheet order":"Sheet order",link:"Hyperlink",Slicers:"Slicers",PivotTables:"PivotTables",Sparklines:"Sparklines",properties:"Properties",fonts:"Fonts",lists:"Lists","table styles":"Table styles","slide size and order":"Slide size and order",animations:"Animations",transition:"Transition",background:"Background"},Q={fr:()=>import("./PKSF7EEP.js"),es:()=>import("./6F3QJFJ4.js"),de:()=>import("./Y3O2JYJG.js"),"zh-CN":()=>import("./7XBCPZLM.js"),ja:()=>import("./DPANBRR3.js"),ko:()=>import("./GSKIFKHN.js")},X=new Map([["app","properties"],["bg","background"],["clrMap","colors"],["contentStatus","status"],["core properties","properties"],["creator","author"],["custom","custom properties"],["description","comments"],["fontTable","fonts"],["keywords","tags"],["numbering","lists"],["presentation","slide size and order"],["presProps","properties"],["tableStyles","table styles"],["timing","animations"],["viewProps","view"]]),ee=["Slicers","PivotTables","Sparklines","link"],te=(e,t)=>ee.includes(t)?e==="object"||e==="chart":e==="settings",k=(e,t)=>e.replace(/\{(\w+)\}/gu,(o,i)=>String(t[i]??o));function C(e,{ui:t,places:o,terms:i},r){let l=({kind:c,number:a,to:n,name:s})=>{if(s&&["shape","sheet","cell","cells"].includes(c))return s;let h=s&&(c==="settings"&&X.get(s)||s);if(h&&te(c,h)&&Object.hasOwn(i,h))return i[h];let f=o[c],[u,p,m]=typeof f=="string"?[f,`${f} {n}`,`${f} {n}-{to}`]:f,v=a===void 0?u:n!==void 0&&n>a?k(m,{n:a,to:n}):k(p,{n:a});return s?`${v} ${s}`:v};return{lang:e,t:(c,a={})=>k(t[c],{provider:r||t.storage,...a}),place:(c=[])=>c.map(l).join(t.separator)}}async function T(e,t){let o=N(e);if(o!=="en")try{return C(o,await Q[o](),t)}catch{}return C("en",x,t)}var oe=C("en",x),S=(e,t)=>/\.[^./\\]+$/u.test(e)?e.replace(/(\.[^.]+)$/u,` (${t})$1`):`${e} (${t})`,j=(e,t)=>e.length!==t.length||e.some((o,i)=>o!==t[i]);async function ie({conflict:e,fileName:t,mine:o,opened:i}){let{writeZipIncremental:r,officePackageKind:l}=await import("./VDW77PMF.js"),{base:c,local:a,remote:n}=e,s=new Map,h=(f,u,p)=>s.set(f+(l(u)?u.slice(u.lastIndexOf(".")):".bin"),p);return i&&j(i.bytes,c.bytes)&&h("Originally opened",i.file.name,i.bytes),h("Before conflicting edits",c.file.name,c.bytes),h("My edits",t,o),j(o,a)&&h("Combined before conflict",c.file.name,a),h("Cloud version",n.file.name,n.bytes),{name:`${t.replace(/\.[^./\\]+$/u,"")} (recovery).zip`,bytes:await r(null,s,void 0,{extraStore:new Set(s.keys())})}}async function ae({base:e,local:t,remote:o}){let{diffOpcPackages:i}=await import("./VDW77PMF.js"),r=async n=>{let s=await i(e.bytes,n);return["changed","added","removed"].flatMap(h=>s[h].map(f=>({name:f,change:h})))},[l,c]=await Promise.all([r(o.bytes),r(t)]),a=new Set(c.map(({name:n})=>n));return{remote:l,local:c,both:l.filter(({name:n})=>a.has(n))}}function ne(e,t,o){let i=URL.createObjectURL(t),r=e.createElement("a");r.href=i,r.download=o,r.style.display="none",e.body.append(r);try{r.click()}finally{r.remove(),setTimeout(()=>URL.revokeObjectURL(i),1e3)}}function y(e,t,o){let i=/\.zip$/iu.test(o)?"application/zip":F(o);ne(e,new Blob([new Uint8Array(t)],{type:i}),o)}var se=new Set(["again","more","saveFailed"]),re=class extends b{static resultEvent="office-save-conflict-result";static styles=[...b.styles,...R(W).slice(1)];static properties={...b.properties,request:{attribute:!1},text:{attribute:!1},choosing:{state:!0},choices:{state:!0},isExpanded:{state:!0},comparison:{state:!0},problem:{state:!0}};answer={action:"cancel"};listId=`office-conflict-${++ce}`;constructor(){super(),this.kind="confirm",this.request=null,this.text=oe,this.choosing=!1,this.choices={},this.isExpanded=!1,this.comparison=void 0,this.problem=""}open(e,t){this.text=t,this.request=e;let{choices:o,problem:i}=e;this.choices=_(this.overlaps,o),i&&(this.choosing=se.has(i.key)&&this.overlaps.length>0,this.problem=[t.t(i.key),i.reason].filter(Boolean).join(" "))}get overlaps(){let{conflict:e,problem:t}=this.request??{};return t?.key==="failed"?[]:e?.overlaps??[]}finishWith(e){this.answer=e,this.finish(e.action!=="cancel")}resultDetail(e){return{confirmed:e,value:"",answer:e?this.answer:{action:"cancel"}}}dismiss(e){e!=="backdrop"&&(this.choosing?this.showList(!1):this.finish(!1))}accept(){}initialFocus(){return this.renderRoot.querySelector(this.choosing?"h2":".choice, .cancel")}showList(e){this.choosing=e,this.problem="",this.renderRoot.querySelector(e?"h2":'[data-action="choose"]')?.focus()}showNext(){let e=this.renderRoot,t=e.querySelector("[data-current]"),o=q(this.overlaps,this.choices,Number(t?.dataset.overlap??-1)),i=e.querySelector(`[data-overlap="${o}"]`);i&&(this.markCurrent(i),i.querySelector("input")?.focus({preventScroll:!0}),i.scrollIntoView({block:"start"}))}markCurrent(e){e&&(this.renderRoot.querySelector("[data-current]")?.removeAttribute("data-current"),e.setAttribute("data-current",""))}chooseRest(e){this.choices={...Object.fromEntries(this.overlaps.map(({id:t})=>[t,e])),...this.choices}}async run(e,t){this.problem="";try{await e()}catch{this.problem=this.text.t(t)}}download(e){let{request:t,ownerDocument:o}=this;if(!t)return;let{conflict:i,fileName:r,mine:l}=t,{t:c}=this.text;e==="all"?this.run(async()=>{let a=await ie(t);this.isConnected&&y(o,a.bytes,a.name)},"archiveFailed"):this.run(()=>{if(e==="mine")return y(o,l,r);let{file:a,bytes:n}=i.remote;y(o,n,S(a.name,c("downloadLatest")))},"downloadFailed")}toggleDetails(){this.isExpanded=!this.isExpanded;let{conflict:e}=this.request??{};!this.isExpanded||this.comparison||!e||ae(e).then(t=>this.comparison=t,()=>this.comparison="failed")}alert(){return d`<p class="problem" role="alert">${this.problem}</p>`}actions(e,t,o){let{t:i}=this.text,{conflict:r}=o,l=r.remote.file.kind!==r.base.file.kind,c=this.overlaps.length>0,a=(s,h,f=!1)=>d`<button
				type="button"
				class=${f?"choice primary":"choice"}
				data-action=${s}
				@click=${()=>s==="choose"?this.showList(!0):this.finishWith({action:s})}
				><strong>${i(s)}</strong><span>${i(h)}</span></button
			>`,n=(s,h)=>d`<button type="button" data-download=${s} @click=${()=>this.download(s)}
				>${i(h)}</button
			>`;return d`<h2 id=${e}>${i("title")}</h2>
			${this.alert()}
			<div class="explanation" id=${t}>
				<p>${i(c?"introOverlaps":"introWhole",{file:o.fileName})}</p>
				<p>${i(o.keeps==="library"?"keptDevice":"keptOpen")}</p>
				${l?d`<p>${i("formatChanged")}</p>`:g}
			</div>
			<div class="choices">
				${c?a("choose","chooseHint",!0):g}
				${o.canCopy?a("copy","copyHint",!c):g}
				${o.canReload&&!l?a("latest",o.keeps==="library"?"latestHintLibrary":"latestHintDownload"):g}
			</div>
			<div class="downloads" role="group" aria-labelledby="${e}-downloads">
				<span id="${e}-downloads">${i("downloads")}</span>
				${n("mine","downloadMine")}${n("latest","downloadLatest")}${n("all","downloadAll")}
			</div>
			<div class="details">
				<button
					type="button"
					class="disclosure"
					aria-expanded=${this.isExpanded?"true":"false"}
					aria-controls="${e}-details"
					@click=${()=>this.toggleDetails()}
					>${i("inspect")}</button
				>
				<div id="${e}-details" ?hidden=${!this.isExpanded}
					>${this.isExpanded?I(r.issues??[],this.comparison,this.text):g}</div
				>
			</div>
			<div class="actions">
				<button type="button" class="cancel" @click=${()=>this.finish(!1)}
					>${i("cancel")}</button
				>
			</div>`}list(e,t){let{t:o}=this.text,{overlaps:i,choices:r}=this,l=i.length,c=i.filter(({id:n})=>r[n]).length,a=(n,s)=>d`<button
				type="button"
				data-rest=${n}
				?disabled=${c===l}
				@click=${()=>this.chooseRest(n)}
				>${o(s)}</button
			>`;return d`<h2 id=${e} tabindex="-1">${o("title")}</h2>
			${this.alert()}
			<p class="explanation" id=${t}>${o("note")}</p>
			<div class="bulk">
				${a("mine","restMine")}${a("theirs","restTheirs")}
				<button type="button" data-clear ?disabled=${c===0} @click=${()=>this.choices={}}
					>${o("clear")}</button
				>
			</div>
			<div
				class="list"
				@focusin=${n=>this.markCurrent(n.target.closest("[data-overlap]"))}
				>${K({overlaps:i,choices:r,text:this.text,uid:this.listId,choose:({id:n},s)=>this.choices={...this.choices,[n]:s}})}</div
			>
			<div class="actions footer">
				<span class="progress" role="status">${o("progress",{n:c,total:l})}</span>
				<button type="button" data-next ?disabled=${c===l} @click=${()=>this.showNext()}
					>${o("next")}</button
				>
				<button type="button" class="cancel" @click=${()=>this.showList(!1)}
					>${o("back")}</button
				>
				<button
					type="button"
					class="primary"
					data-apply
					?disabled=${c!==l}
					@click=${()=>this.finishWith({action:"choose",choices:{...r}})}
					>${o("apply")}</button
				>
			</div>`}renderContent(e,t){let{request:o,text:i}=this;return o?d`<div class="conflict" lang=${i.lang}
			>${this.choosing?this.list(e,t):this.actions(e,t,o)}</div
		>`:d`<h2 id=${e}>${i.t("title")}</h2><p id=${t}></p>`}},ce=0,le=O("office-ui-save-conflict",()=>re);function H(e,t,o){return A({tag:"office-ui-save-conflict",define:le,host:o,configure:i=>i.open(e,t),result:i=>i.answer,fallback:{action:"cancel"}})}async function $e(e,{host:t,locale:o,provider:i,previous:r}){let{choices:l,conflict:c}=e,a=r&&l&&{key:z(r,c,l)};return H({...a?{problem:a}:{},...e},await T(o,i),t)}var de=(e,t)=>e.length===t.length&&e.every((o,i)=>o===t[i]);function z(e,t,o){return(t.overlaps??[]).every(({id:i})=>Object.hasOwn(o,i))?"failed":de(e.remote.bytes,t.remote.bytes)?"more":"again"}var he=e=>e instanceof Error?e.message:void 0;async function ke(e,t){let{storage:o,bytes:i,meta:r,host:l}=e,c=await T(e.locale(),o.label),a=$(t),n,s,h=(f,u)=>{let p=he(u);s={key:f,...p?{reason:p}:{}}};for(;;){let f=await H({conflict:a,fileName:r.fileName,mine:i,canCopy:!0,canReload:!!o.reload,...n?{choices:n}:{},...s?{problem:s}:{}},c,l);if(s=void 0,f.action==="cancel")return;if(f.action==="latest"){if(e.isEdited()){h("editedMeanwhile");continue}try{y(document,i,S(r.fileName,c.t("mine")));let p=await o.reload();return await e.openLatest(p),p.shown(),{fileName:p.fileName,keepOriginal:!1,isReopened:!0}}catch(p){h("latestFailed",p);continue}}if(f.action==="copy"){let{fileName:p,keepOriginal:m}=await w(o,i,{...r,fileName:S(r.fileName,"copy"),reason:"saveAs"}).catch(v=>(h("copyFailed",v),{fileName:"",keepOriginal:!1}));if(s)continue;return{fileName:p,keepOriginal:m}}let u={...n,...f.choices};n=u;try{let{stored:p,...m}=await w(o,i,{...r,choices:u});return p?await pe(e,m,p,c):m}catch(p){let m=$(p);m?(h(z(a,m,u)),a=m):h("saveFailed",p)}}}async function pe(e,t,o,i){let{t:r,lang:l}=i??await T(e.locale(),e.storage.label),c=!1;if(!e.isEdited())try{await e.showCombined(o),o.shown(),c=!0}catch{}let{showNoticeBar:a}=await import("./CL34BI7Y.js").catch(()=>({showNoticeBar:void 0})),n=e.noticeAfter?.();if(n&&a){let s=n.ownerDocument.createElement("div");s.setAttribute(L,""),s.lang=l,n.after(s),M(n,s),a(s,r(c?"shown":"notShown"),r("close"))}return{...t,isCombined:c}}export{$e as askHostConflict,H as askSaveConflict,z as problemAfterChoices,ke as resolveSaveConflict,pe as settleStored};
