import"./RU4CZU7U.js";import{a as $}from"./4GV2AGQD.js";import"./RVD4IDIC.js";import{b as l,f as i}from"./5C7XULRA.js";import"./GTXINLME.js";var u={0:"Empty",1:"Null",2:"Integer",3:"Long",4:"Single",5:"Double",6:"Currency",7:"Date",8:"String",10:"Error",11:"Boolean",14:"Decimal",17:"Byte",20:"LongLong"};function h(e){if(e.vt===8){let t=e.tailByte===void 0?"":` + &H${e.tailByte.toString(16).toUpperCase().padStart(2,"0")}`;return JSON.stringify(e.value)+(e.truncated?"\u2026":t)}return e.vt===11?e.value?"True":"False":String(e.value??u[e.vt])}function f(e,t){return l`<thead
		><tr
			><th scope="col">${e(t?"watchExpression":"localName")}</th
			><th scope="col">${e("localValue")}</th> <th scope="col">${e("localType")}</th></tr
		></thead
	>`}function m(e,t,a,n){return l`<button
		type="button"
		class="watch-toggle"
		aria-label=${e}
		title=${e}
		?disabled=${a}
		aria-pressed=${String(!!t)}
		@click=${n}
		>${t??l`<span aria-hidden="true">+</span>`}</button
	>`}function v(e,t,a){return l`<table aria-label=${t("locals")}>
		${f(t,!1)}
		<tbody
			>${e.current?.locals.map(n=>{let{name:o}=n,s=e.isWatched(o);return l`<tr
					><th scope="row"
						>${m(t(s?"removeWatch":"addWatch",{name:o}),s?a:null,!s&&e.watchesFull,()=>e.watch(o))}<bdi>${o}</bdi></th
					>
					<td><bdi>${h(n)}</bdi></td>
					<td>${u[n.vt]}</td></tr
				>`})}</tbody
		>
	</table>`}function b(e,t,a){let n=new Map(e.current?.locals.map(r=>[r.name.toLowerCase(),r])),o=r=>{r.preventDefault();let c=r.currentTarget.querySelector("input");e.addWatch(c.value)&&(c.value="")},s=e.watchesFull;return l`<form class="watch-add" @submit=${o}
			><input
				type="text"
				autocomplete="off"
				spellcheck="false"
				maxlength=${e.maxExpression}
				aria-label=${t("watchExpression")}
				placeholder=${t("watchPlaceholder")}
				?disabled=${s}
			/><button type="submit" ?disabled=${s}>${t("addExpression")}</button></form
		>${e.watches.size?l`<table aria-label=${t("watches")}>
						${f(t,!0)}
						<tbody
							>${[...e.watches].map(([r,c])=>{let{value:p,error:d}=e.result(r)??{value:n.get(r)};return l`<tr
									><th scope="row"
										>${m(t("removeWatch",{name:c}),a,!1,()=>e.removeWatch(r))}<bdi
											>${c}</bdi
										></th
									>
									<td class=${d?"failed":i}
										><bdi
											>${d?e.explain(d,t):p?h(p):t("notAvailable")}</bdi
										></td
									>
									<td>${p?u[p.vt]:""}</td></tr
								>`})}</tbody
						>
					</table>`:l`<p>${t("noWatches")}</p>`}`}function x(e,t,a,n){return l`${w(e,t)}${a?b(e,t,n):e.snapshot?v(e,t,n):i}`}function w(e,t){let a=e.snapshot,n=e.current;if(!a||!n)return l`<p>${t("pauseToInspect")}</p>`;let o=a.deferredFrom,s=a.conditionError;return l`${s?l`<p class="failed" role="alert"
						>${t("conditionFailed",{line:(o??a.stack[0]??n).line,reason:e.explain(s,t)})}</p
					>`:i}<div class="debug-stack">
			<label
				>${t("callStack")}<select
					.value=${$(String(e.frame))}
					@change=${r=>e.select(r.currentTarget.selectedIndex)}
				>
					${a.stack.map((r,c)=>l`<option value=${String(c)} ?selected=${e.frame===c}
								>${r.module}.${r.procedure} ·
								${t("position",{line:r.line,column:r.column})}</option
							>`)}
				</select></label
			>
			${a.reason==="assert"||a.reason==="stop"?l`<code>${a.reason==="assert"?"Debug.Assert":"Stop"}</code>`:i}
			${o?t("deferredAt",{procedure:o.procedure,line:o.line}):i}
			${a.stackTruncated||n.localsTruncated?t("incompleteSnapshot"):i}
		</div>`}export{x as renderInspector};
