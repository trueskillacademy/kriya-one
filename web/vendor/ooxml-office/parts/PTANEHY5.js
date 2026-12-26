import{a as p,b as y,c as w}from"./N4KJEJGI.js";import"./ZG2FVT5Y.js";import{b as x}from"./Y7JG5TWK.js";import{a as v}from"./WAYEBWCM.js";import"./7EF7TCKR.js";import"./CI53Y46J.js";import{h as m,l as F}from"./LQT7J3TJ.js";import{g as b}from"./2BM6P2OY.js";import"./5TS5OXTT.js";import"./RU4CZU7U.js";import{b as n,f as D}from"./5C7XULRA.js";import{b as B,d as E}from"./VLHGUYIN.js";import"./GVJMFCU6.js";import"./MIH222V3.js";import"./OU6QTCA2.js";import"./PM42IOQB.js";import"./6EDCXBX3.js";import"./IQ2G3E5E.js";import"./TYYZWMVI.js";import"./QVOZVINV.js";import"./P3SBXK7G.js";import"./6YJUZEHE.js";import"./W63SWPWH.js";import"./ILXKJ3IV.js";import"./TK5BGHRH.js";import"./4E5H7CGN.js";import"./MIL35M2U.js";import"./OI4GS5SG.js";import"./KWRH73OI.js";import"./C7Y4XX64.js";import"./VBN4TMN7.js";import"./WR2E4Q7P.js";import"./KDJWJ5UP.js";import"./MTSDAAHN.js";import"./VOGXNWRZ.js";import"./OGMKAWGA.js";import"./WHPQGP4Z.js";import"./XSH6SD5E.js";import"./TUQ3YPAM.js";import"./JRS3QMXR.js";import"./RWIST4QZ.js";import"./OWOQJMCB.js";import"./RWL3IVQH.js";import"./G3VQDMBL.js";import"./DKDFATTN.js";import"./TFD6HL2J.js";import"./IGJ6LOCU.js";import"./5EGYWYNL.js";import"./6EEOZCH6.js";import"./PZYZZV3V.js";import"./G2QSQTOM.js";import"./3TRZR5OU.js";import"./F2LMX4EW.js";import"./WVDSMRCO.js";import"./DDS6TDLW.js";import"./QJUQ2ZKE.js";import"./57X6G4QT.js";import"./G3CONJXC.js";import"./VNBZBLYG.js";import"./4A3N3272.js";import"./BW2S7W4G.js";import"./DT77WUFH.js";import"./UXE7STRO.js";import"./U25AO4GA.js";import"./7C66YHHO.js";import"./KAOJHUWC.js";import"./TRHPSQXF.js";import"./L2JHHUBZ.js";import"./E7OBHO7L.js";import"./SHDATVRH.js";import"./WF6WB7PL.js";import"./OGZSMPNB.js";import"./HSFWV3VU.js";import"./PH34XOIX.js";import"./MJBEZ27K.js";import"./O3KR5GMQ.js";import"./NYVTVQYV.js";import"./R3Y2EXCE.js";import"./2YVZABDN.js";import"./EQENMLNU.js";import"./YBTZGMTG.js";import"./KA3GFGSC.js";import"./6K54BQOZ.js";import"./I5ZXUTPZ.js";import"./2SGBNULE.js";import"./RFIN37MT.js";import"./ASIYVT2T.js";import"./MUHX4Q5A.js";import"./AEPOBSGM.js";import"./NYM3E7AI.js";import"./H462CHTG.js";import"./M5ASCKRP.js";import"./3WQRGNBA.js";import"./U3DWVGSJ.js";import"./PATXTC4N.js";import"./7CPFV7GR.js";import"./GLO3GBWO.js";import"./C5GJTKUM.js";import"./UPCIUDWS.js";import"./LJ5BBZKX.js";import"./AWGHTIEO.js";import"./WOJC27JE.js";import"./5JIWKRDD.js";import"./HAMKV7R7.js";import"./7QO6UN2H.js";import{ia as A}from"./KRM4QATO.js";import"./HWGFJOG4.js";import"./PFGR5Z5D.js";import"./4UYP6LSP.js";import"./CD6FD27Z.js";import"./DFGVOFOQ.js";import"./GTXINLME.js";var k="The text has changed since, so nothing was replaced.",h=class{status;#e;async run(e,u,t,i){this.#e?.abort();let r=this.#e=new AbortController,s=()=>r.abort();e.signal.addEventListener("abort",s,{signal:r.signal}),this.status=u,e.refresh();let a;try{let o=await t(r.signal);if(r.signal.aborted)return;a=i(o)}catch{if(r.signal.aborted)return;a="The service did not answer. Try again later."}this.status=a,e.refresh()}},L=100,S=e=>Array.isArray(e)?e.filter(u=>typeof u=="string"&&u.trim()).slice(0,L):[],z=e=>e.currentTarget.value;function W(e,u,t){if(e.replace?.(u)){t.close();return}return k}var O=class{constructor(e,u,t){this.provider=e,this.language=u,this.source=t,this.#e=t.text}provider;language;source;heading="Thesaurus";#e;#u=[];#t=new h;get status(){return this.#t.status}open(e){this.#e?this.#i(e):this.#t.status="Select a word first."}#i(e){let u=this.#e.trim();u&&(this.#u=[],this.#t.run(e,"Looking up...",t=>this.provider.lookup(u,{language:this.language,signal:t}),t=>(this.#u=S(t),this.#u.length?void 0:"No synonyms found.")))}body(e){let{text:u}=e;return n`<div class="row">
				<label
					>${u("Word")}<input
						type="text"
						.value=${this.#e}
						@input=${t=>{this.#e=z(t)}}
						@keydown=${t=>{t.key==="Enter"&&this.#i(e)}}
				/></label>
				<button type="button" @click=${()=>this.#i(e)}>${u("Look up")}</button>
			</div>
			<ul aria-label=${u("Synonyms")}>
				${this.#u.map(t=>n`<li>
							<span>${t}</span>
							<button
								type="button"
								aria-label=${`${u("Replace")}: ${t}`}
								?disabled=${!this.source.replace}
								@click=${()=>{this.#t.status=W(this.source,t,e),e.refresh()}}
							>
								${u("Replace")}
							</button>
						</li>`)}
			</ul>`}},I=class{constructor(e,u,t){this.provider=e,this.language=u,this.source=t,this.#e=e.languages[0]?.code??"",t.text||(this.#t.status="Select the text to translate first.")}provider;language;source;heading="Translate";#e;#u="";#t=new h;get status(){return this.#t.status}#i(e){this.#u="",this.#t.run(e,"Translating...",u=>this.provider.translate(this.source.text,{to:this.#e,from:this.language,signal:u}),u=>{this.#u=typeof u=="string"?u:""})}body(e){let{text:u}=e;return n`<label
				>${u("Text")}<textarea rows="4" readonly .value=${this.source.text}></textarea>
			</label>
			<div class="row">
				<label
					>${u("Translate to")}<select
						@change=${t=>{this.#e=z(t)}}
					>
						${this.provider.languages.map(({code:t,name:i})=>n`<option value=${t} ?selected=${t===this.#e}>${i}</option>`)}
					</select></label
				>
				<button type="button" ?disabled=${!this.source.text} @click=${()=>this.#i(e)}>
					${u("Translate")}
				</button>
			</div>
			<label
				>${u("Translation")}<textarea rows="4" readonly .value=${this.#u}></textarea>
			</label>`}actions(e){return n`<button
			type="button"
			?disabled=${!this.#u||!this.source.replace}
			@click=${()=>{this.#t.status=W(this.source,this.#u,e),e.refresh()}}
		>
			${e.text("Replace")}
		</button>`}},$=["fr","de","es","zh-CN","ja","ko"],N={Spelling:["Orthographe","Rechtschreibung","Ortograf\xEDa","\u62FC\u5199\u68C0\u67E5","\u30B9\u30DA\u30EB \u30C1\u30A7\u30C3\u30AF","\uB9DE\uCDA4\uBC95 \uAC80\uC0AC"],Thesaurus:["Dictionnaire des synonymes","Thesaurus","Sin\xF3nimos","\u540C\u4E49\u8BCD\u5E93","\u985E\u7FA9\u8A9E\u8F9E\u5178","\uB3D9\uC758\uC5B4 \uC0AC\uC804"],Translate:["Traduire","\xDCbersetzen","Traducir","\u7FFB\u8BD1","\u7FFB\u8A33","\uBC88\uC5ED"],"Custom Dictionary":["Dictionnaire personnel","Benutzerw\xF6rterbuch","Diccionario personalizado","\u81EA\u5B9A\u4E49\u8BCD\u5178","\u30E6\u30FC\u30B6\u30FC\u8F9E\u66F8","\uC0AC\uC6A9\uC790 \uC9C0\uC815 \uC0AC\uC804"],Close:["Fermer","Schlie\xDFen","Cerrar","\u5173\u95ED","\u9589\u3058\u308B","\uB2EB\uAE30"],Replace:["Remplacer","Ersetzen","Reemplazar","\u66FF\u6362","\u7F6E\u63DB","\uBC14\uAFB8\uAE30"],"Look up":["Rechercher","Nachschlagen","Buscar","\u67E5\u627E","\u691C\u7D22","\uCC3E\uAE30"],Word:["Mot","Wort","Palabra","\u5355\u8BCD","\u5358\u8A9E","\uB2E8\uC5B4"],Synonyms:["Synonymes","Synonyme","Sin\xF3nimos","\u540C\u4E49\u8BCD","\u985E\u7FA9\u8A9E","\uB3D9\uC758\uC5B4"],"Looking up...":["Recherche en cours...","Wird nachgeschlagen...","Buscando...","\u6B63\u5728\u67E5\u627E...","\u691C\u7D22\u3057\u3066\u3044\u307E\u3059...","\uCC3E\uB294 \uC911..."],"No synonyms found.":["Aucun synonyme trouv\xE9.","Keine Synonyme gefunden.","No se han encontrado sin\xF3nimos.","\u672A\u627E\u5230\u540C\u4E49\u8BCD\u3002","\u985E\u7FA9\u8A9E\u304C\u898B\u3064\u304B\u308A\u307E\u305B\u3093\u3002","\uB3D9\uC758\uC5B4\uB97C \uCC3E\uC744 \uC218 \uC5C6\uC2B5\uB2C8\uB2E4."],Text:["Texte","Text","Texto","\u6587\u672C","\u30C6\u30AD\u30B9\u30C8","\uD14D\uC2A4\uD2B8"],"Translate to":["Traduire en","\xDCbersetzen in","Traducir a","\u7FFB\u8BD1\u4E3A","\u7FFB\u8A33\u5148\u306E\u8A00\u8A9E","\uBC88\uC5ED\uD560 \uC5B8\uC5B4"],Translation:["Traduction","\xDCbersetzung","Traducci\xF3n","\u8BD1\u6587","\u7FFB\u8A33\u7D50\u679C","\uBC88\uC5ED \uACB0\uACFC"],"Translating...":["Traduction en cours...","Wird \xFCbersetzt...","Traduciendo...","\u6B63\u5728\u7FFB\u8BD1...","\u7FFB\u8A33\u3057\u3066\u3044\u307E\u3059...","\uBC88\uC5ED\uD558\uB294 \uC911..."],"The service did not answer. Try again later.":["Le service n\u2019a pas r\xE9pondu. R\xE9essayez plus tard.","Der Dienst hat nicht geantwortet. Versuchen Sie es sp\xE4ter erneut.","El servicio no ha respondido. Int\xE9ntelo de nuevo m\xE1s tarde.","\u670D\u52A1\u672A\u54CD\u5E94\u3002\u8BF7\u7A0D\u540E\u91CD\u8BD5\u3002","\u30B5\u30FC\u30D3\u30B9\u304C\u5FDC\u7B54\u3057\u307E\u305B\u3093\u3067\u3057\u305F\u3002\u5F8C\u3067\u3082\u3046\u4E00\u5EA6\u304A\u8A66\u3057\u304F\u3060\u3055\u3044\u3002","\uC11C\uBE44\uC2A4\uAC00 \uC751\uB2F5\uD558\uC9C0 \uC54A\uC558\uC2B5\uB2C8\uB2E4. \uB098\uC911\uC5D0 \uB2E4\uC2DC \uC2DC\uB3C4\uD558\uC138\uC694."],"The text has changed since, so nothing was replaced.":["Le texte a chang\xE9 entre-temps ; rien n\u2019a \xE9t\xE9 remplac\xE9.","Der Text wurde inzwischen ge\xE4ndert. Es wurde nichts ersetzt.","El texto ha cambiado mientras tanto; no se ha reemplazado nada.","\u6587\u672C\u5DF2\u66F4\u6539\uFF0C\u56E0\u6B64\u672A\u66FF\u6362\u4EFB\u4F55\u5185\u5BB9\u3002","\u30C6\u30AD\u30B9\u30C8\u304C\u5909\u66F4\u3055\u308C\u305F\u305F\u3081\u3001\u4F55\u3082\u7F6E\u63DB\u3055\u308C\u307E\u305B\u3093\u3067\u3057\u305F\u3002","\uD14D\uC2A4\uD2B8\uAC00 \uBCC0\uACBD\uB418\uC5B4 \uBC14\uAFBC \uB0B4\uC6A9\uC774 \uC5C6\uC2B5\uB2C8\uB2E4."],"Select a word first.":["S\xE9lectionnez d\u2019abord un mot.","Markieren Sie zuerst ein Wort.","Seleccione primero una palabra.","\u8BF7\u5148\u9009\u62E9\u4E00\u4E2A\u5355\u8BCD\u3002","\u6700\u521D\u306B\u5358\u8A9E\u3092\u9078\u629E\u3057\u3066\u304F\u3060\u3055\u3044\u3002","\uBA3C\uC800 \uB2E8\uC5B4\uB97C \uC120\uD0DD\uD558\uC138\uC694."],"Select the text to translate first.":["S\xE9lectionnez d\u2019abord le texte \xE0 traduire.","Markieren Sie zuerst den zu \xFCbersetzenden Text.","Seleccione primero el texto que desea traducir.","\u8BF7\u5148\u9009\u62E9\u8981\u7FFB\u8BD1\u7684\u6587\u672C\u3002","\u6700\u521D\u306B\u7FFB\u8A33\u3059\u308B\u30C6\u30AD\u30B9\u30C8\u3092\u9078\u629E\u3057\u3066\u304F\u3060\u3055\u3044\u3002","\uBA3C\uC800 \uBC88\uC5ED\uD560 \uD14D\uC2A4\uD2B8\uB97C \uC120\uD0DD\uD558\uC138\uC694."],"Not in dictionary":["Absent du dictionnaire","Nicht im W\xF6rterbuch","No est\xE1 en el diccionario","\u4E0D\u5728\u8BCD\u5178\u4E2D","\u8F9E\u66F8\u306B\u306A\u3044\u5358\u8A9E","\uC0AC\uC804\uC5D0 \uC5C6\uC74C"],"Change to":["Remplacer par","\xC4ndern in","Cambiar por","\u66F4\u6539\u4E3A","\u4FEE\u6B63\u5019\u88DC","\uBC14\uAFC0 \uB0B4\uC6A9"],Suggestions:["Suggestions","Vorschl\xE4ge","Sugerencias","\u5EFA\u8BAE","\u5019\u88DC","\uCD94\uCC9C \uB2E8\uC5B4"],"Ignore Once":["Ignorer","Einmal ignorieren","Omitir una vez","\u5FFD\u7565\u4E00\u6B21","1 \u56DE\u7121\u8996","\uD55C \uBC88 \uAC74\uB108\uB6F0\uAE30"],"Ignore All":["Ignorer tout","Alle ignorieren","Omitir todas","\u5168\u90E8\u5FFD\u7565","\u3059\u3079\u3066\u7121\u8996","\uBAA8\uB450 \uAC74\uB108\uB6F0\uAE30"],"Add to Dictionary":["Ajouter au dictionnaire","Zum W\xF6rterbuch hinzuf\xFCgen","Agregar al diccionario","\u6DFB\u52A0\u5230\u8BCD\u5178","\u8F9E\u66F8\u306B\u8FFD\u52A0","\uC0AC\uC804\uC5D0 \uCD94\uAC00"],Change:["Modifier","\xC4ndern","Cambiar","\u66F4\u6539","\u4FEE\u6B63","\uBC14\uAFB8\uAE30"],"Change All":["Remplacer tout","Alle \xE4ndern","Cambiar todo","\u5168\u90E8\u66F4\u6539","\u3059\u3079\u3066\u4FEE\u6B63","\uBAA8\uB450 \uBC14\uAFB8\uAE30"],"Checking...":["V\xE9rification en cours...","Wird \xFCberpr\xFCft...","Comprobando...","\u6B63\u5728\u68C0\u67E5...","\u30C1\u30A7\u30C3\u30AF\u3057\u3066\u3044\u307E\u3059...","\uAC80\uC0AC\uD558\uB294 \uC911..."],"The spelling check is complete.":["La v\xE9rification de l\u2019orthographe est termin\xE9e.","Die Rechtschreibpr\xFCfung ist abgeschlossen.","La revisi\xF3n ortogr\xE1fica ha finalizado.","\u62FC\u5199\u68C0\u67E5\u5DF2\u5B8C\u6210\u3002","\u30B9\u30DA\u30EB \u30C1\u30A7\u30C3\u30AF\u304C\u5B8C\u4E86\u3057\u307E\u3057\u305F\u3002","\uB9DE\uCDA4\uBC95 \uAC80\uC0AC\uAC00 \uC644\uB8CC\uB418\uC5C8\uC2B5\uB2C8\uB2E4."],"The word could not be added to the dictionary.":["Le mot n\u2019a pas pu \xEAtre ajout\xE9 au dictionnaire.","Das Wort konnte nicht zum W\xF6rterbuch hinzugef\xFCgt werden.","No se ha podido agregar la palabra al diccionario.","\u65E0\u6CD5\u5C06\u8BE5\u5355\u8BCD\u6DFB\u52A0\u5230\u8BCD\u5178\u3002","\u5358\u8A9E\u3092\u8F9E\u66F8\u306B\u8FFD\u52A0\u3067\u304D\u307E\u305B\u3093\u3067\u3057\u305F\u3002","\uB2E8\uC5B4\uB97C \uC0AC\uC804\uC5D0 \uCD94\uAC00\uD560 \uC218 \uC5C6\uC2B5\uB2C8\uB2E4."],"Words you added":["Mots que vous avez ajout\xE9s","Von Ihnen hinzugef\xFCgte W\xF6rter","Palabras que ha agregado","\u60A8\u6DFB\u52A0\u7684\u5355\u8BCD","\u8FFD\u52A0\u3057\u305F\u5358\u8A9E","\uCD94\uAC00\uD55C \uB2E8\uC5B4"],"The dictionary is empty.":["Le dictionnaire est vide.","Das W\xF6rterbuch ist leer.","El diccionario est\xE1 vac\xEDo.","\u8BCD\u5178\u4E3A\u7A7A\u3002","\u8F9E\u66F8\u306F\u7A7A\u3067\u3059\u3002","\uC0AC\uC804\uC774 \uBE44\uC5B4 \uC788\uC2B5\uB2C8\uB2E4."],Add:["Ajouter","Hinzuf\xFCgen","Agregar","\u6DFB\u52A0","\u8FFD\u52A0","\uCD94\uAC00"],"Remove {word}":["Supprimer {word}","{word} entfernen","Quitar {word}","\u5220\u9664 {word}","{word} \u3092\u524A\u9664","{word} \uC81C\uAC70"]};function M(e){let u=$.findIndex(t=>t===B(e,$,"en"));return(t,i="")=>E(N[t][u]??t,{word:i})}var q=`:host {
	display: contents;
}
/* Over the Options dialog, which opens the custom dictionary. */
office-ui-dialog {
	z-index: calc(var(--office-z-popover) + 200);
}
.fields {
	display: flex;
	flex-direction: column;
	gap: var(--office-space-2);
	min-width: min(22rem, 80vw);
}
label,
.list {
	display: flex;
	flex-direction: column;
	gap: var(--office-space-0);
}
.row {
	display: flex;
	align-items: end;
	gap: var(--office-space-2);
}
.row > label {
	flex: 1;
}
button,
select,
input,
textarea {
	box-sizing: border-box;
	min-height: var(--office-control-height);
	padding: var(--office-space-0) var(--office-space-2);
	border: var(--office-border-width) solid var(--office-control-border);
	border-radius: var(--office-radius);
	background: var(--office-background);
	color: inherit;
	font: inherit;
}
textarea {
	resize: vertical;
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
button:focus-visible,
select:focus-visible,
input:focus-visible,
textarea:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: calc(-1 * var(--office-focus-width));
}
ul {
	max-height: 12rem;
	margin: 0;
	padding: 0;
	overflow: auto;
	list-style: none;
}
li {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--office-space-2);
}
.actions {
	display: flex;
	flex-wrap: wrap;
	justify-content: end;
	gap: var(--office-space-2);
}
.status {
	min-height: 1.4em;
	margin: 0;
	color: var(--office-muted-foreground);
}
`,P=class extends F{static styles=m(q);static properties={page:{attribute:!1},locale:{type:String}};closing=new AbortController;constructor(){super(),this.page=void 0,this.locale="en"}get text(){return M(this.locale)}get signal(){return this.closing.signal}connectedCallback(){this.closing.signal.aborted&&(this.closing=new AbortController),super.connectedCallback(),this.page?.open?.(this)}disconnectedCallback(){this.closing.abort(),super.disconnectedCallback()}refresh(){this.requestUpdate()}close(){this.renderRoot.querySelector("office-ui-dialog")?.close()}render(){let{page:e,text:u}=this;return e?n`<office-ui-dialog
			open
			heading=${u(e.heading)}
			close-label=${u("Close")}
			@office-dialog-closed=${()=>this.remove()}
		>
			<div class="fields">
				${e.body(this)}
				<p class="status" role="status">${e.status?u(e.status):""}</p>
			</div>
			<div class="actions" slot="footer">
				${e.actions?.(this)}
				<button type="button" @click=${()=>this.close()}>${u("Close")}</button>
			</div>
		</office-ui-dialog>`:D}},j=b("office-ui-proofing-dialog",()=>P,[v]),T=400,V=class{constructor(e,u,t,i){this.provider=e,this.language=u,this.document=t,this.openDictionary=i}provider;language;document;openDictionary;heading="Spelling";#e=new Map;#u=new Set;#t=new Set;#i=0;#r=0;#s;#a="";#o;#n=new h;#d(e){return A(this.document.text(e)??"").map(({word:u,start:t})=>({piece:e,word:u,start:t,end:t+u.length}))}get status(){return this.#o??this.#n.status}open(e){this.#l(e)}#g(e){let u=new Set;for(let i=0;i<this.document.size;i++)for(let{word:r}of this.#d(i))this.#u.has(r)||u.add(r);let t=[...u];this.#n.run(e,"Checking...",async i=>{let r=new Map;for(let s=0;s<t.length&&!i.aborted;s+=T){let a=await this.provider.check(t.slice(s,s+T),{language:this.language,signal:i});for(let[o,l]of Object.entries(a??{}))r.set(o,S(l))}return r},i=>{for(let r of t)this.#u.add(r);for(let[r,s]of i)this.#e.set(r,s)}).then(()=>{!e.signal.aborted&&!this.#n.status&&this.#l(e)})}#l(e){for(this.#s=void 0,this.#n.status=void 0;this.#i<this.document.size;this.#i++,this.#r=0){let u=this.#d(this.#i).find(({word:t,start:i})=>i>=this.#r&&!this.#t.has(t)&&(this.#e.has(t)||!this.#u.has(t)));if(u)return this.#u.has(u.word)?(this.#s=u,this.#a=this.#e.get(u.word)?.[0]??"",this.document.reveal(u),e.refresh()):this.#g(e)}this.#n.status="The spelling check is complete.",e.refresh()}#c(e){this.#o=void 0,this.#l(e)}#h(e,u){let t=this.#s;t&&(u&&this.#t.add(t.word),this.#r=t.end,this.#c(e))}#C(e,u){let t=this.#s,i=this.#a;if(!t||!i)return;let r=[t];if(u)for(let d=0;d<this.document.size;d++)for(let c of this.#d(d))c.word===t.word&&(c.piece!==t.piece||c.start!==t.start)&&r.push(c);let{piece:s,start:a,end:o,word:l}=t,f=this.document.text(s)?.slice(a,o)===l;if(!f||!this.document.replace(r,i)){this.#r=f?o:0,this.#o=k,this.#l(e);return}this.#t.add(i);let R=r.filter(d=>d.piece===s&&d.start<a).length;this.#r=o+(i.length-l.length)*(R+1),this.#c(e)}async#p(e){let u=this.#s?.word;if(u)try{await this.provider.addWord?.(u,this.language),this.#t.add(u),this.#s?.word===u&&this.#c(e)}catch{this.#o="The word could not be added to the dictionary.",e.refresh()}}body(e){let{text:u}=e,t=this.#s?.word??"";return n`<label
				>${u("Not in dictionary")}<input type="text" readonly .value=${t}
			/></label>
			<label
				>${u("Change to")}<input
					type="text"
					?disabled=${!t||!this.document.canEdit}
					.value=${this.#a}
					@input=${i=>{this.#a=i.currentTarget.value,e.refresh()}}
			/></label>
			<div class="actions" role="group" aria-label=${u("Suggestions")}>
				${(this.#e.get(t)??[]).slice(0,8).map(i=>n`<button
							type="button"
							?disabled=${!this.document.canEdit}
							@click=${()=>{this.#a=i,e.refresh()}}
						>
							${i}
						</button>`)}
			</div>`}actions(e){let u=(i,r,s=!1)=>n`<button type="button" ?disabled=${!this.#s||s} @click=${r}>
				${e.text(i)}
			</button>`,t=!this.document.canEdit||!this.#a;return n`${this.openDictionary?n`<button type="button" @click=${this.openDictionary}>
						${e.text("Custom Dictionary")}
					</button>`:""}
		${u("Ignore Once",()=>this.#h(e,!1))}
		${u("Ignore All",()=>this.#h(e,!0))}
		${u("Add to Dictionary",()=>{this.#p(e)},!this.provider.addWord)}
		${u("Change",()=>this.#C(e,!1),t)}
		${u("Change All",()=>this.#C(e,!0),t)}`}},U=class{constructor(e,u){this.provider=e,this.language=u}provider;language;heading="Custom Dictionary";#e=[];#u="";#t=new h;get status(){return this.#t.status}open(e){this.#i(e,async()=>{})}#i(e,u){this.#t.run(e,"Looking up...",async()=>(await u(),this.provider.userWords?.(this.language)),t=>(this.#e=Array.isArray(t)?t.filter(i=>typeof i=="string").slice(0,5e3):[],this.#e.length?void 0:"The dictionary is empty."))}#r(e){let u=this.#u.trim();!u||!this.provider.addWord||(this.#u="",this.#i(e,()=>this.provider.addWord?.(u,this.language)))}body(e){let{text:u}=e,{addWord:t,removeWord:i}=this.provider;return n`<div class="row" ?hidden=${!t}>
				<label
					>${u("Word")}<input
						type="text"
						maxlength="100"
						.value=${this.#u}
						@input=${r=>{this.#u=r.currentTarget.value}}
						@keydown=${r=>{r.key==="Enter"&&this.#r(e)}}
				/></label>
				<button type="button" @click=${()=>this.#r(e)}>${u("Add")}</button>
			</div>
			<ul aria-label=${u("Words you added")}>
				${this.#e.map(r=>n`<li>
							<span>${r}</span>
							<button
								type="button"
								aria-label=${u("Remove {word}",r)}
								?disabled=${!i}
								@click=${()=>this.#i(e,()=>this.provider.removeWord?.(r,this.language))}
							>
								×
							</button>
						</li>`)}
			</ul>`}};function C(e,u){let t=x(e.host),i=t?.ownerDocument;if(!t||!i)return;j(i.defaultView?.customElements);let r=i.createElement("office-ui-proofing-dialog");r.locale=e.locale,r.page=u,t.appendChild(r),e.closed&&r.signal.addEventListener("abort",e.closed,{once:!0})}var g=({providers:e,locale:u})=>e.language??u;function H(e,u){let t=e.providers.thesaurus;t&&C(e,new O(t,g(e),u))}function _(e,u){let t=e.providers.translation;t&&C(e,new I(t,g(e),u))}function G(e,u){let t=e.providers.spelling;if(!t)return;let i=t.userWords?()=>K({...e,closed:void 0}):void 0;C(e,new V(t,g(e),u,i))}function K(e){let u=e.providers.spelling;u?.userWords&&C(e,new U(u,g(e)))}function J(e,u){return[...y(e,!0)].filter(({readOnly:t})=>!t).map(({runs:t,...i})=>{let r="",s=[];return t.forEach((a,o)=>{let l=r.length;r+=p(a)?`
`:a.text,p(a)||s.push({index:o,start:l,end:r.length})}),{key:JSON.stringify([e.id,i]),slideIndex:u,text:r,target:i,runs:s}})}var Q=class{constructor(e,u){this.host=e,this.canEdit=u;let t=Math.max(0,e()?.currentSlide()??0);this.#r();let i=s=>this.#u.get(s)?.slideIndex??0,r=this.#e.filter(s=>i(s)<t);this.#e.splice(0,this.#e.length,...this.#e.slice(r.length),...r)}host;canEdit;#e=[];#u=new Map;#t;#i;#r(){let e=this.host()?.deck?.slides()??[];e!==this.#i?.over&&(this.#i=void 0);let u=this.#i?.slides??e;if(u!==this.#t){this.#t=u;let t=new Set(this.#e);this.#u=new Map(u.flatMap(J).map(i=>[i.key,i]));for(let i of this.#u.keys())t.has(i)||this.#e.push(i)}return u}#s(e){return this.#r(),this.#u.get(this.#e[e]??"")}get size(){return this.#r(),this.#e.length}text(e){return this.#s(e)?.text}reveal({piece:e}){let u=this.#s(e);u&&this.host()?.goToSlide(u.slideIndex)}replace(e,u){let t=this.host()?.deck;if(!t)return!1;let i=this.#r(),r=e.flatMap(a=>this.#a(a)),s=w(i,r,u);return s.replacements?(this.#i={slides:s.slides,over:t.slides()},t.commit(s.slides),!0):!1}#a({piece:e,start:u,end:t}){let i=this.#s(e),r=i?.runs.find(s=>u>=s.start&&u<s.end);return!i||!r?[]:[{...i.target,slideIndex:i.slideIndex,segmentIndex:r.index,startOffset:u-r.start,length:t-u,textOffset:u}]}};function Z(e,u){return e?{text:e.text,...u&&e.text?{replace:t=>e.replace(t)}:{}}:{text:""}}function ne(e,u){let t={providers:u.providers,locale:u.locale,host:u.origin,closed:()=>u.selection?.release()};if(e==="spelling"){G(t,new Q(u.host,u.editable));return}let i=Z(u.selection,u.editable);e==="thesaurus"?H(t,i):_(t,i)}export{ne as openReviewProofing};
