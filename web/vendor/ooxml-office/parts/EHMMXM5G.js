import{a as de,b as Ce,c as S,d as ce,e as pe,f as U,g as Ee,h as w,i as he}from"./GZ7IEUTY.js";import{a as me}from"./PTGXB3GI.js";import"./WWAYOKUG.js";import{a as z}from"./YNWVAHHI.js";import"./TVE5KGTI.js";import{a as N,b as f,c as j,d as F,e as q,f as M}from"./LYJLOWOF.js";import{i as v}from"./565CM7FJ.js";import{d as oe}from"./PBIJMI26.js";import"./DAHXTKHC.js";import"./EXRX5JVK.js";import"./5NIEIW5N.js";import"./DRFX7TJ4.js";import"./MUKL3WUU.js";import"./5UGP6TND.js";import"./BRCJI6ZE.js";import"./B7MZ43VG.js";import{d as g,j as ee}from"./UC7XIL4B.js";import"./BUQFVV62.js";import"./O3Y6374J.js";import{g as ae,h as re,k as ne,l as le,o as se}from"./Y7QWONCA.js";import"./PTNQ6PNH.js";import{vd as A,xd as Z}from"./6EYUULWJ.js";import"./R3S24UN4.js";import"./WTQ3RKK6.js";import"./7RGBMJLA.js";import"./IJCRKJSR.js";import"./OCZCBAFQ.js";import"./3RHZE3GK.js";import"./UAJNBQO6.js";import"./MJAKVGTM.js";import"./5VGMRND5.js";import"./55NPYOH4.js";import"./76H2GN6D.js";import"./G3UK2UV5.js";import"./6KGVSKTZ.js";import"./C6ANDVCF.js";import"./VHHDYER3.js";import"./FWG3JQT4.js";import"./QGRGENLB.js";import"./DYNHZNPO.js";import{c as ie}from"./4JFGR5Q3.js";import"./TNKE2MEF.js";import"./CBQXNQY3.js";import"./FN4QMUSD.js";import"./ENZPRBVO.js";import"./X4WZGSWB.js";import"./GLJP3EXR.js";import"./ECEERPTJ.js";import"./44PPMQ47.js";import"./WFI365M7.js";import"./LEPE4FK2.js";import"./TOD7PWTR.js";import"./JOZLCC5X.js";import"./JNUSD2UD.js";import"./FTOXHV4O.js";import"./SFDAUU3R.js";import"./7S53YV7A.js";import"./LR5XSGSM.js";import"./WKMCGVOV.js";import"./IH6GEJUR.js";import"./U26WAJTE.js";import"./N7RWBI53.js";import"./NJSDWITZ.js";import"./Z7Y3RTWI.js";import"./YT62O2G2.js";import"./33OJTD7W.js";import{a as P,b as $,c as L,d as y,e as ue,f as T,g as te}from"./JUZCYDEO.js";import"./ATFML4QQ.js";import"./UHIW2KMZ.js";import"./B7QETIWX.js";import"./QY6HT5JF.js";import"./AMXTNWZO.js";import"./VNMNKF3S.js";import"./BDN4ECZR.js";import"./IRABGTWI.js";import"./7GDZI57D.js";import"./GJQOBRKM.js";import"./JFMK4KIG.js";import"./6XAZ6HU5.js";import"./GBFIJA5T.js";import"./3I7ODBP4.js";import"./V7TJHMKZ.js";import"./V62BJJWY.js";import"./3GBOAMAD.js";import"./CAS6WUIM.js";import"./XYV6ZZPB.js";import"./OEHTX6RW.js";import"./6TZBWGXA.js";import"./NLKE2AG2.js";import"./IKTN6N6Y.js";import"./Q4DCYKQ7.js";import"./3AO3GRV7.js";import"./3OEON444.js";import"./PSHZSF7C.js";import"./LJC5LHC5.js";import"./4RFN3ZUM.js";import"./JCWLJ2GM.js";import"./SQDWGJAM.js";import"./CIBFI5DA.js";import"./VJ5LKIMA.js";import"./DVSZYZUO.js";import"./X46WDRRE.js";import"./PSM5JATG.js";import"./WKPS2H62.js";import"./B6LLMZPT.js";import{a as x}from"./4GV2AGQD.js";import"./W6QK4MU5.js";import"./5PGFNYCC.js";import"./ENMIENNU.js";import"./JEHN3IFY.js";import"./7HGMCL2U.js";import"./RVD4IDIC.js";import{b as C,f as D}from"./5C7XULRA.js";import"./4LBHXTQ5.js";import{c as J}from"./VLHGUYIN.js";import"./M5ASCKRP.js";import"./3WQRGNBA.js";import"./KRM4QATO.js";import"./HWGFJOG4.js";import"./PFGR5Z5D.js";import{Cb as Y,Gb as I,ma as V,na as G,oa as O,pb as X,rb as Q}from"./3SNILYA3.js";import"./4UYP6LSP.js";import"./CD6FD27Z.js";import"./DFGVOFOQ.js";import"./GTXINLME.js";var xe=[["","Automatic"],["hundreds","Hundreds"],["thousands","Thousands"],["millions","Millions"],["billions","Billions"]];function k(u,t,i,a,r){return C`<label
		>${u.t(t)}<select
			aria-label=${u.t(t)}
			.value=${x(i)}
			?disabled=${u.disabled}
			@change=${l=>r(l.target.value)}
			>${a.map(([l,n])=>C`<option value=${l}>${u.t(n)}</option>`)}</select
		></label
	>`}function H(u,t,i,a){return C`<label
		>${u.t(t)}<input
			type="text"
			aria-label=${u.t(t)}
			.value=${x(i)}
			?disabled=${u.disabled}
			@change=${r=>a(r.target.value)}
	/></label>`}function Be(u,t,i){let a=t.plotArea.axes[i];if(!a)return D;let r=n=>u.send({op:"axisOptions",axisIndex:i,edit:n}),l=a.scaling?.kind==="val";return C`${u.check("Visible",!a.hidden,n=>r({visible:n}))}${H(u,"Axis title",a.title?.tx?.value??a.title?.tx?.rich?.text??"",n=>r({title:n.trim()||null}))}${u.check("Major gridlines",!!a.majorGridlines,n=>r({majorGridlines:n}))}${u.check("Minor gridlines",!!a.minorGridlines,n=>r({minorGridlines:n}))}${l?C`${H(u,"Number format",a.numberFormat?.formatCode??"",n=>r({numberFormat:n.trim()?{formatCode:n.trim(),sourceLinked:!1}:null}))}${a.units?.unit==="percentage"?D:k(u,"Display units",a.units?.unit??"",xe,n=>r({units:n||null}))}`:D}`}function be(u,t,i){let a=t.plotArea.series[i];if(!a||a.ownerIndex!==void 0)return D;let r=a.layoutProperties,l=O(t),n=H(u,"Series name",a.tx?.value??a.tx?.rich?.text??"",e=>u.send({op:"seriesName",seriesIndex:i,name:e})),m=l==="clusteredColumn"||l==="pareto"?C`${u.check("By category",!!r?.aggregation,e=>u.send({op:"binning",seriesIndex:i,binning:e?"category":{...r?.binning}}))}${r?.aggregation?D:["overflow","underflow"].map(e=>u.number(e==="overflow"?"Overflow bin":"Underflow bin",typeof r?.binning?.[e]=="number"?r.binning[e]:void 0,s=>u.send({op:"binning",seriesIndex:i,binning:{...r?.binning,[e]:s??"auto"}})))}`:D,d=t.plotArea.axes.findIndex(e=>e.scaling?.kind==="cat"),o=l==="funnel"&&d>=0?u.number("Gap width",(()=>{let e=t.plotArea.axes[d].scaling;return e?.kind==="cat"&&typeof e.gapWidth=="number"?Math.round(e.gapWidth*100):void 0})(),e=>{e!==void 0&&(e<0||e>500)||u.send({op:"axis",axisIndex:d,edit:{scaling:{kind:"cat",gapWidth:e===void 0?"auto":e/100}}})}):D,c=r?.geography,p=l==="regionMap"?C`<fieldset
					><legend>${u.t("Map")}</legend>${c?C`${k(u,"Map projection",c.projectionType??"auto",[["auto","Automatic"],...Y.map(e=>[e,e.charAt(0).toUpperCase()+e.slice(1)])],e=>u.send({op:"regionMap",seriesIndex:i,options:{projectionType:e}}))}${k(u,"Map area",c.viewedRegionType??"auto",[["auto","Automatic"],["dataOnly","Only regions with data"],["world","World"]],e=>u.send({op:"regionMap",seriesIndex:i,options:{viewedRegionType:e}}))}`:D}${k(u,"Map labels",r?.regionLabelLayout??"auto",[["auto","Automatic"],["none","None"],["bestFitOnly","Best fit only"],["showAll","Show all"]],e=>u.send({op:"regionMap",seriesIndex:i,options:{regionLabelLayout:e}}))}${c?.geoCacheXml?D:C`<p role="note">
									${u.t("Map outlines here are approximate. Office draws a new map only after it adds map data through its online service.")}
								</p>`}</fieldset
				>`:D;return C`${n}${m}${o}${p}`}var De=["Chart title","Chart type","Series","Add series","Remove series","Connector lines","Subtotal points","Bin size","Bin count","Parent labels","None","Banner","Overlapping","Mean line","Mean marker","Outliers","Inner points","Quartile method","Inclusive","Exclusive","Axis","Minimum","Maximum","Major unit","Minor unit","Show tick labels","Point label","Show value","Waterfall","Histogram","Box and Whisker","Treemap","Sunburst","Funnel","Map","Series name","Pareto line","Visible","Axis title","Major gridlines","Minor gridlines","Number format","Display units","Category axis","Value axis","Percentage axis","Automatic","Hundreds","Thousands","Millions","Billions","By category","Overflow bin","Underflow bin","Gap width","Map projection","Map area","Map labels","Mercator","Miller","Robinson","Albers","Only regions with data","World","Best fit only","Show all","Pareto","Map outlines here are approximate. Office draws a new map only after it adds map data through its online service."],Ae={en:De,de:["Diagrammtitel","Diagrammtyp","Datenreihe","Datenreihe hinzuf\xFCgen","Datenreihe entfernen","Verbindungslinien","Zwischensummenpunkte","Klassenbreite","Klassenanzahl","\xDCbergeordnete Beschriftungen","Keine","Banner","\xDCberlappend","Mittelwertlinie","Mittelwertmarkierung","Ausrei\xDFer","Innere Punkte","Quartilmethode","Inklusiv","Exklusiv","Achse","Minimum","Maximum","Haupteinheit","Hilfseinheit","Teilstrichbeschriftungen anzeigen","Datenpunktbeschriftung","Wert anzeigen","Wasserfall","Histogramm","Kastengrafik","Treemap","Sunburst","Trichter","Karte","Datenreihenname","Pareto-Linie","Sichtbar","Achsentitel","Hauptgitternetzlinien","Hilfsgitternetzlinien","Zahlenformat","Anzeigeeinheiten","Rubrikenachse","Gr\xF6\xDFenachse","Prozentachse","Automatisch","Hunderter","Tausender","Millionen","Milliarden","Nach Kategorie","\xDCberlaufklasse","Unterlaufklasse","Abstandsbreite","Kartenprojektion","Kartenbereich","Kartenbeschriftungen","Mercator","Miller","Robinson","Albers","Nur Regionen mit Daten","Welt","Nur optimale Anpassung","Alle anzeigen","Pareto","Die Kartenumrisse sind hier angen\xE4hert. Office zeichnet eine neue Karte erst, nachdem es \xFCber seinen Onlinedienst Kartendaten hinzugef\xFCgt hat."],fr:["Titre du graphique","Type de graphique","S\xE9rie","Ajouter une s\xE9rie","Supprimer la s\xE9rie","Lignes de connexion","Points de sous-total","Largeur de classe","Nombre de classes","\xC9tiquettes parentes","Aucune","Banni\xE8re","Superpos\xE9es","Ligne de moyenne","Marqueur de moyenne","Valeurs aberrantes","Points internes","M\xE9thode des quartiles","Inclusive","Exclusive","Axe","Minimum","Maximum","Unit\xE9 principale","Unit\xE9 secondaire","Afficher les \xE9tiquettes de graduation","\xC9tiquette de point","Afficher la valeur","Cascade","Histogramme","Bo\xEEte \xE0 moustaches","Compartimentage","Rayons de soleil","Entonnoir","Carte","Nom de la s\xE9rie","Courbe de Pareto","Visible","Titre de l\u2019axe","Quadrillage principal","Quadrillage secondaire","Format de nombre","Unit\xE9s d\u2019affichage","Axe des abscisses","Axe des ordonn\xE9es","Axe des pourcentages","Automatique","Centaines","Milliers","Millions","Milliards","Par cat\xE9gorie","Classe de d\xE9passement sup\xE9rieur","Classe de d\xE9passement inf\xE9rieur","Largeur de l\u2019intervalle","Projection cartographique","Zone cartographique","\xC9tiquettes de carte","Mercator","Miller","Robinson","Albers","Uniquement les r\xE9gions avec des donn\xE9es","Monde","Ajustement optimal uniquement","Afficher tout","Pareto","Les contours de la carte sont approximatifs ici. Office ne dessine une nouvelle carte qu\u2019apr\xE8s y avoir ajout\xE9 des donn\xE9es cartographiques via son service en ligne."],es:["T\xEDtulo del gr\xE1fico","Tipo de gr\xE1fico","Serie","Agregar serie","Quitar serie","L\xEDneas de conexi\xF3n","Puntos de subtotal","Ancho del intervalo","N\xFAmero de intervalos","Etiquetas principales","Ninguna","Banda","Superpuestas","L\xEDnea de media","Marcador de media","Valores at\xEDpicos","Puntos internos","M\xE9todo de cuartiles","Inclusivo","Exclusivo","Eje","M\xEDnimo","M\xE1ximo","Unidad principal","Unidad secundaria","Mostrar etiquetas de graduaci\xF3n","Etiqueta de punto","Mostrar valor","Cascada","Histograma","Cajas y bigotes","Rect\xE1ngulos","Proyecci\xF3n solar","Embudo","Mapa","Nombre de la serie","L\xEDnea de Pareto","Visible","T\xEDtulo del eje","L\xEDneas de divisi\xF3n principales","L\xEDneas de divisi\xF3n secundarias","Formato de n\xFAmero","Unidades de visualizaci\xF3n","Eje de categor\xEDas","Eje de valores","Eje de porcentaje","Autom\xE1tico","Centenas","Miles","Millones","Miles de millones","Por categor\xEDa","Discretizaci\xF3n de desbordamiento","Discretizaci\xF3n de subdesbordamiento","Ancho del intervalo","Proyecci\xF3n de mapa","\xC1rea del mapa","Etiquetas de mapa","Mercator","Miller","Robinson","Albers","Solo regiones con datos","Mundo","Solo mejor ajuste","Mostrar todo","Pareto","Aqu\xED los contornos del mapa son aproximados. Office dibuja un mapa nuevo solo despu\xE9s de a\xF1adirle datos de mapa mediante su servicio en l\xEDnea."],"zh-CN":["\u56FE\u8868\u6807\u9898","\u56FE\u8868\u7C7B\u578B","\u7CFB\u5217","\u6DFB\u52A0\u7CFB\u5217","\u5220\u9664\u7CFB\u5217","\u8FDE\u63A5\u7EBF","\u5C0F\u8BA1\u6570\u636E\u70B9","\u7BB1\u5BBD\u5EA6","\u7BB1\u6570\u91CF","\u7236\u7EA7\u6807\u7B7E","\u65E0","\u6A2A\u5E45","\u91CD\u53E0","\u5E73\u5747\u503C\u7EBF","\u5E73\u5747\u503C\u6807\u8BB0","\u5F02\u5E38\u503C","\u5185\u90E8\u6570\u636E\u70B9","\u56DB\u5206\u4F4D\u6570\u65B9\u6CD5","\u5305\u542B","\u4E0D\u5305\u542B","\u5750\u6807\u8F74","\u6700\u5C0F\u503C","\u6700\u5927\u503C","\u4E3B\u8981\u5355\u4F4D","\u6B21\u8981\u5355\u4F4D","\u663E\u793A\u523B\u5EA6\u6807\u7B7E","\u6570\u636E\u70B9\u6807\u7B7E","\u663E\u793A\u6570\u503C","\u7011\u5E03\u56FE","\u76F4\u65B9\u56FE","\u7BB1\u5F62\u56FE","\u6811\u72B6\u56FE","\u65ED\u65E5\u56FE","\u6F0F\u6597\u56FE","\u5730\u56FE","\u7CFB\u5217\u540D\u79F0","\u6392\u5217\u7EBF","\u53EF\u89C1","\u5750\u6807\u8F74\u6807\u9898","\u4E3B\u8981\u7F51\u683C\u7EBF","\u6B21\u8981\u7F51\u683C\u7EBF","\u6570\u5B57\u683C\u5F0F","\u663E\u793A\u5355\u4F4D","\u5206\u7C7B\u8F74","\u6570\u503C\u8F74","\u767E\u5206\u6BD4\u8F74","\u81EA\u52A8","\u767E","\u5343","\u767E\u4E07","\u5341\u4EBF","\u6309\u7C7B\u522B","\u6EA2\u51FA\u7BB1","\u4E0B\u6EA2\u7BB1","\u95F4\u9699\u5BBD\u5EA6","\u5730\u56FE\u6295\u5F71","\u5730\u56FE\u533A\u57DF","\u5730\u56FE\u6807\u7B7E","\u58A8\u5361\u6258","\u7C73\u52D2","\u7F57\u5BBE\u68EE","\u963F\u5C14\u4F2F\u65AF","\u4EC5\u9650\u5305\u542B\u6570\u636E\u7684\u533A\u57DF","\u4E16\u754C","\u4EC5\u6700\u4F73\u5339\u914D","\u5168\u90E8\u663E\u793A","\u6392\u5217\u56FE","\u6B64\u5904\u7684\u5730\u56FE\u8F6E\u5ED3\u4E3A\u8FD1\u4F3C\u503C\u3002Office \u4EC5\u5728\u901A\u8FC7\u5176\u8054\u673A\u670D\u52A1\u6DFB\u52A0\u5730\u56FE\u6570\u636E\u540E\u624D\u4F1A\u7ED8\u5236\u65B0\u5730\u56FE\u3002"],ja:["\u30B0\u30E9\u30D5 \u30BF\u30A4\u30C8\u30EB","\u30B0\u30E9\u30D5\u306E\u7A2E\u985E","\u7CFB\u5217","\u7CFB\u5217\u306E\u8FFD\u52A0","\u7CFB\u5217\u306E\u524A\u9664","\u30B3\u30CD\u30AF\u30BF\u306E\u7DDA","\u5C0F\u8A08\u306E\u30C7\u30FC\u30BF\u8981\u7D20","\u30D3\u30F3\u306E\u5E45","\u30D3\u30F3\u306E\u6570","\u89AA\u30E9\u30D9\u30EB","\u306A\u3057","\u30D0\u30CA\u30FC","\u91CD\u306A\u308A","\u5E73\u5747\u7DDA","\u5E73\u5747\u30DE\u30FC\u30AB\u30FC","\u7279\u7570\u30DD\u30A4\u30F3\u30C8","\u5185\u5074\u306E\u30DD\u30A4\u30F3\u30C8","\u56DB\u5206\u4F4D\u6570\u8A08\u7B97","\u5305\u62EC\u7684\u306A\u4E2D\u592E\u5024","\u6392\u4ED6\u7684\u306A\u4E2D\u592E\u5024","\u8EF8","\u6700\u5C0F\u5024","\u6700\u5927\u5024","\u4E3B\u5358\u4F4D","\u88DC\u52A9\u5358\u4F4D","\u76EE\u76DB\u30E9\u30D9\u30EB\u3092\u8868\u793A","\u30C7\u30FC\u30BF\u8981\u7D20\u306E\u30E9\u30D9\u30EB","\u5024\u3092\u8868\u793A","\u30A6\u30A9\u30FC\u30BF\u30FC\u30D5\u30A9\u30FC\u30EB","\u30D2\u30B9\u30C8\u30B0\u30E9\u30E0","\u7BB1\u3072\u3052\u56F3","\u30C4\u30EA\u30FC\u30DE\u30C3\u30D7","\u30B5\u30F3\u30D0\u30FC\u30B9\u30C8","\u3058\u3087\u3046\u3054","\u30DE\u30C3\u30D7","\u7CFB\u5217\u540D","\u30D1\u30EC\u30FC\u30C8\u7DDA","\u8868\u793A","\u8EF8\u30E9\u30D9\u30EB","\u4E3B\u8EF8\u76EE\u76DB\u7DDA","\u88DC\u52A9\u76EE\u76DB\u7DDA","\u8868\u793A\u5F62\u5F0F","\u8868\u793A\u5358\u4F4D","\u9805\u76EE\u8EF8","\u5024\u8EF8","\u30D1\u30FC\u30BB\u30F3\u30C8\u8EF8","\u81EA\u52D5","\u767E","\u5343","\u767E\u4E07","\u5341\u5104","\u30AB\u30C6\u30B4\u30EA\u5225","\u30D3\u30F3\u306E\u30AA\u30FC\u30D0\u30FC\u30D5\u30ED\u30FC","\u30D3\u30F3\u306E\u30A2\u30F3\u30C0\u30FC\u30D5\u30ED\u30FC","\u8981\u7D20\u306E\u9593\u9694","\u5730\u56F3\u6295\u5F71\u6CD5","\u30DE\u30C3\u30D7 \u30A8\u30EA\u30A2","\u30DE\u30C3\u30D7 \u30E9\u30D9\u30EB","\u30E1\u30EB\u30AB\u30C8\u30EB\u56F3\u6CD5","\u30DF\u30E9\u30FC\u56F3\u6CD5","\u30ED\u30D3\u30F3\u30BD\u30F3\u56F3\u6CD5","\u30A2\u30EB\u30D9\u30EB\u30B9\u56F3\u6CD5","\u30C7\u30FC\u30BF\u306E\u3042\u308B\u5730\u57DF\u306E\u307F","\u4E16\u754C","\u53CE\u307E\u308B\u3082\u306E\u306E\u307F","\u3059\u3079\u3066\u8868\u793A","\u30D1\u30EC\u30FC\u30C8\u56F3","\u3053\u3053\u306B\u8868\u793A\u3055\u308C\u308B\u5730\u56F3\u306E\u8F2A\u90ED\u306F\u8FD1\u4F3C\u5024\u3067\u3059\u3002Office \u306F\u3001\u30AA\u30F3\u30E9\u30A4\u30F3 \u30B5\u30FC\u30D3\u30B9\u3067\u5730\u56F3\u30C7\u30FC\u30BF\u3092\u8FFD\u52A0\u3057\u305F\u5F8C\u306B\u306E\u307F\u65B0\u3057\u3044\u30DE\u30C3\u30D7\u3092\u63CF\u753B\u3057\u307E\u3059\u3002"],ko:["\uCC28\uD2B8 \uC81C\uBAA9","\uCC28\uD2B8 \uC885\uB958","\uACC4\uC5F4","\uACC4\uC5F4 \uCD94\uAC00","\uACC4\uC5F4 \uC81C\uAC70","\uC5F0\uACB0\uC120","\uBD80\uBD84\uD569 \uB370\uC774\uD130 \uC694\uC18C","\uACC4\uAE09\uAD6C\uAC04 \uB108\uBE44","\uACC4\uAE09\uAD6C\uAC04 \uC218","\uC0C1\uC704 \uB808\uC774\uBE14","\uC5C6\uC74C","\uBC30\uB108","\uACB9\uCE68","\uD3C9\uADE0\uC120","\uD3C9\uADE0 \uD45C\uC2DD","\uC774\uC0C1\uAC12","\uB0B4\uBD80 \uC694\uC18C","\uC0AC\uBD84\uC704\uC218 \uACC4\uC0B0","\uD3EC\uAD04 \uC911\uC559\uAC12","\uB2E8\uB3C5 \uC911\uC559\uAC12","\uCD95","\uCD5C\uC18C","\uCD5C\uB300","\uC8FC \uB2E8\uC704","\uBCF4\uC870 \uB2E8\uC704","\uB208\uAE08 \uB808\uC774\uBE14 \uD45C\uC2DC","\uB370\uC774\uD130 \uC694\uC18C \uB808\uC774\uBE14","\uAC12 \uD45C\uC2DC","\uD3ED\uD3EC","\uD788\uC2A4\uD1A0\uADF8\uB7A8","\uC0C1\uC790 \uC218\uC5FC","\uD2B8\uB9AC\uB9F5","\uC120\uBC84\uC2A4\uD2B8","\uAE54\uB54C\uAE30\uD615","\uC9C0\uB3C4","\uACC4\uC5F4 \uC774\uB984","\uD30C\uB808\uD1A0 \uC120","\uD45C\uC2DC","\uCD95 \uC81C\uBAA9","\uC8FC \uB208\uAE08\uC120","\uBCF4\uC870 \uB208\uAE08\uC120","\uD45C\uC2DC \uD615\uC2DD","\uD45C\uC2DC \uB2E8\uC704","\uD56D\uBAA9 \uCD95","\uAC12 \uCD95","\uBC31\uBD84\uC728 \uCD95","\uC790\uB3D9","\uBC31","\uCC9C","\uBC31\uB9CC","\uC2ED\uC5B5","\uD56D\uBAA9\uBCC4","\uC624\uBC84\uD50C\uB85C \uACC4\uAE09\uAD6C\uAC04","\uC5B8\uB354\uD50C\uB85C \uACC4\uAE09\uAD6C\uAC04","\uAC04\uACA9 \uB108\uBE44","\uC9C0\uB3C4 \uD22C\uC601\uBC95","\uC9C0\uB3C4 \uC601\uC5ED","\uC9C0\uB3C4 \uB808\uC774\uBE14","\uBA54\uB974\uCE74\uD1A0\uB974","\uBC00\uB7EC","\uB85C\uBE48\uC2A8","\uC54C\uBCA0\uB974\uC2A4","\uB370\uC774\uD130\uAC00 \uC788\uB294 \uC9C0\uC5ED\uB9CC","\uC804 \uC138\uACC4","\uAC00\uC7A5 \uC801\uD569\uD55C \uD56D\uBAA9\uB9CC","\uBAA8\uB450 \uD45C\uC2DC","\uD30C\uB808\uD1A0","\uC5EC\uAE30\uC758 \uC9C0\uB3C4 \uC724\uACFD\uC120\uC740 \uADFC\uC0AC\uCE58\uC785\uB2C8\uB2E4. Office\uB294 \uC628\uB77C\uC778 \uC11C\uBE44\uC2A4\uB97C \uD1B5\uD574 \uC9C0\uB3C4 \uB370\uC774\uD130\uB97C \uCD94\uAC00\uD55C \uD6C4\uC5D0\uB9CC \uC0C8 \uC9C0\uB3C4\uB97C \uADF8\uB9BD\uB2C8\uB2E4."]};function fe(u,t){return Ae[J(u)][De.indexOf(t)]??t}var Fe=`:host {
	display: block;
	color: var(--office-foreground);
	font: inherit;
}
fieldset {
	margin: 8px 0;
	border: 1px solid var(--office-border);
	padding: 8px;
}
label {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 8px;
	margin: 6px 0;
}
input,
select {
	color: var(--office-foreground);
	background: var(--office-surface);
	border: 1px solid var(--office-border);
	max-width: 180px;
	padding: 4px;
}
button {
	margin: 4px;
	color: var(--office-foreground);
	background: var(--office-surface);
	border: 1px solid var(--office-border);
	padding: 4px 8px;
}
`,ve=class extends se{static styles=ne(Fe);static properties={space:{attribute:!1},locale:{type:String},disabled:le};seriesIndex=0;axisIndex=0;pointIndex=0;send(u){this.disabled||re(this,"office-chart-ex-edit",{action:u})}t(u){return fe(this.locale??"en",u)}check(u,t,i){return C`<label
			>${this.t(u)}<input
				type="checkbox"
				aria-label=${this.t(u)}
				.checked=${x(t??!1)}
				?disabled=${this.disabled}
				@change=${a=>i(a.target.checked)}
		/></label>`}number(u,t,i){return C`<label
			>${this.t(u)}<input
				type="number"
				aria-label=${this.t(u)}
				.value=${x(t===void 0?"":String(t))}
				?disabled=${this.disabled}
				@change=${a=>{let r=a.target,l=r.value===""?void 0:Number(r.value);(l===void 0||Number.isFinite(l))&&i(l)}}
		/></label>`}host(){return{t:u=>this.t(u),send:u=>this.send(u),disabled:this.disabled,check:(u,t,i)=>this.check(u,t,i),number:(u,t,i)=>this.number(u,t,i)}}render(){let u=this.space;if(!u)return D;let t=Math.min(this.seriesIndex,u.plotArea.series.length-1),i=u.plotArea.series[t];if(!i)return D;let a=i.layoutProperties,r=Math.min(this.axisIndex,Math.max(0,u.plotArea.axes.length-1)),l=u.plotArea.axes[r],n=O(u)??"waterfall",m={waterfall:"Waterfall",clusteredColumn:"Histogram",pareto:"Pareto",boxWhisker:"Box and Whisker",treemap:"Treemap",sunburst:"Sunburst",funnel:"Funnel",regionMap:"Map"},d=e=>l?.scaling?.kind==="val"&&typeof l.scaling[e]=="number"?l.scaling[e]:void 0,o=(e,s)=>this.send({op:"axis",axisIndex:r,edit:{scaling:{...l?.scaling?.kind==="val"?l.scaling:{kind:"val"},[e]:s??"auto"}}}),c=V(u).categories.length,p=i.dataLabels?.labels.find(e=>e.index===this.pointIndex);return C` <label
				>${this.t("Chart title")}<input
					type="text"
					aria-label=${this.t("Chart title")}
					.value=${x(u.title?.tx?.value??u.title?.tx?.rich?.text??"")}
					?disabled=${this.disabled}
					@change=${e=>this.send({op:"title",text:e.target.value||void 0})}
			/></label>
			<label
				>${this.t("Chart type")}<select
					aria-label=${this.t("Chart type")}
					.value=${x(n)}
					?disabled=${this.disabled}
					@change=${e=>this.send({op:"layout",layout:e.target.value})}
					>${G.filter(e=>e!=="regionMap"||n==="regionMap").map(e=>C`<option value=${e}>${this.t(m[e])}</option>`)}</select
				></label
			>
			<label
				>${this.t("Series")}<select
					aria-label=${this.t("Series")}
					.value=${x(String(t))}
					@change=${e=>{this.seriesIndex=Number(e.target.value),this.requestUpdate()}}
					>${u.plotArea.series.map((e,s)=>C`<option value=${s}>${e.ownerIndex!==void 0&&e.layoutId==="paretoLine"?this.t("Pareto line"):e.tx?.value??e.tx?.rich?.text??s+1}</option>`)}</select
				></label
			>
			<button
				?disabled=${this.disabled||n==="pareto"||!["boxWhisker","clusteredColumn"].includes(i.layoutId)}
				@click=${()=>this.send({op:"addSeries",name:`${this.t("Series")} ${u.plotArea.series.length+1}`,templateIndex:t})}
				>${this.t("Add series")}</button
			>
			<button
				?disabled=${this.disabled||u.plotArea.series.filter(e=>e.ownerIndex===void 0).length<2}
				@click=${()=>this.send({op:"removeSeries",seriesIndex:t})}
				>${this.t("Remove series")}</button
			>
			${be(this.host(),u,t)}
			${i.layoutId==="waterfall"?C`<fieldset
							><legend>${this.t("Waterfall")}</legend>
							${this.check("Connector lines",a?.visibility?.connectorLines??!0,e=>this.send({op:"waterfall",seriesIndex:t,options:{connectorLines:e}}))}
							<label
								>${this.t("Subtotal points")}<input
									aria-label=${this.t("Subtotal points")}
									.value=${x((a?.subtotals??[]).join(", "))}
									?disabled=${this.disabled}
									@change=${e=>{let s=e.target.value,h=s.trim()?s.split(",").map(E=>Number(E.trim())):[];h.every(E=>Number.isSafeInteger(E)&&E>=0&&E<c)&&this.send({op:"waterfall",seriesIndex:t,options:{subtotals:h}})}} /></label
						></fieldset>`:D}
			${i.layoutId==="clusteredColumn"?C`<fieldset
							><legend>${this.t("Histogram")}</legend>${this.number("Bin size",a?.binning?.binSize,e=>{e!==void 0&&e>0&&this.send({op:"binning",seriesIndex:t,binning:{...a?.binning,binSize:e}})})}${this.number("Bin count",a?.binning?.binCount,e=>{if(e!==void 0&&Number.isSafeInteger(e)&&e>0){let{binSize:s,...h}=a?.binning??{};this.send({op:"binning",seriesIndex:t,binning:{...h,binCount:e}})}})}</fieldset
						>`:D}
			${i.layoutId==="treemap"?C`<label
							>${this.t("Parent labels")}<select
								aria-label=${this.t("Parent labels")}
								.value=${x(a?.parentLabelLayout??"banner")}
								?disabled=${this.disabled}
								@change=${e=>this.send({op:"parentLabels",seriesIndex:t,layout:e.target.value})}
								>${["none","banner","overlapping"].map((e,s)=>C`<option value=${e}>${this.t(["None","Banner","Overlapping"][s])}</option>`)}</select
							></label
						>`:D}
			${i.layoutId==="boxWhisker"?C`<fieldset
							><legend>${this.t("Box and Whisker")}</legend
							>${["meanLine","meanMarker","outliers","nonoutliers"].map((e,s)=>this.check(["Mean line","Mean marker","Outliers","Inner points"][s],a?.visibility?.[e],h=>this.send({op:"boxWhisker",seriesIndex:t,options:{[e]:h}})))}<label
								>${this.t("Quartile method")}<select
									aria-label=${this.t("Quartile method")}
									.value=${x(a?.statistics?.quartileMethod??"inclusive")}
									?disabled=${this.disabled}
									@change=${e=>this.send({op:"boxWhisker",seriesIndex:t,options:{quartileMethod:e.target.value}})}
									><option value="inclusive">${this.t("Inclusive")}</option
									><option value="exclusive">${this.t("Exclusive")}</option></select
								></label
							></fieldset
						>`:D}
			${u.plotArea.axes.length?C`<fieldset
							><legend>${this.t("Axis")}</legend
							><select
								aria-label=${this.t("Axis")}
								.value=${x(String(r))}
								@change=${e=>{this.axisIndex=Number(e.target.value),this.requestUpdate()}}
								>${u.plotArea.axes.map((e,s)=>C`<option value=${s}>${this.t(e.scaling?.kind==="cat"?"Category axis":e.units?.unit==="percentage"?"Percentage axis":"Value axis")} ${e.id??s+1}</option>`)}</select
							>${l?.scaling?.kind==="val"?C`${this.number("Minimum",d("min"),e=>o("min",e))}${this.number("Maximum",d("max"),e=>o("max",e))}${this.number("Major unit",d("majorUnit"),e=>{(e===void 0||e>0)&&o("majorUnit",e)})}${this.number("Minor unit",d("minorUnit"),e=>{(e===void 0||e>0)&&o("minorUnit",e)})}`:D}${this.check("Show tick labels",!!l?.tickLabels,e=>this.send({op:"tickLabels",axisIndex:r,visible:e}))}${Be(this.host(),u,r)}</fieldset
						>`:D}
			<fieldset
				><legend>${this.t("Point label")}</legend
				><input
					type="number"
					min="0"
					max=${Math.max(0,c-1)}
					aria-label=${this.t("Point label")}
					.value=${x(String(this.pointIndex))}
					@change=${e=>{let s=Number(e.target.value);Number.isSafeInteger(s)&&s>=0&&s<c&&(this.pointIndex=s,this.requestUpdate())}}
				/>${this.check("Show value",p?.visibility?.value??i.dataLabels?.visibility?.value,e=>this.send({op:"pointLabel",seriesIndex:t,pointIndex:this.pointIndex,label:{...p,visibility:{...p?.visibility,value:e}}}))}</fieldset
			>`}},_=ae("office-ui-chart-ex-options",()=>ve);function $e(u){let t=i=>g(u,`chart.sheet.${i}`);return{heading:t("heading"),addCategory:t("addCategory"),addSeries:t("addSeries"),addCategoryShort:t("addCategoryShort"),addSeriesShort:t("addSeriesShort"),removeCategory:t("removeCategory"),removeSeries:t("removeSeries"),categories:t("categories"),seriesName:t("seriesName"),categoryLabel:t("categoryLabel"),valueCell:t("valueCell"),summary:t("summary"),invalidNumber:t("invalidNumber")}}function ye(u,t,i){let a=u.title.trim(),r=S(u.type);if(r){let m=P(r,a&&!t?{title:a}:{});return t?$(m,d=>{let{title:o,legend:c,...p}=d;return p}):m}let l=U(u.type,u.grouping),n=i??T(l,a&&!t?{title:a}:{});if(i)try{n=L(i,m=>Q(m,l))}catch{}return t?L(n,m=>{let{title:d,...o}=m;return X({...o,autoTitleDeleted:!0},{visible:!1})}):n}function Me(u){return{chartType:g(u,"Chart type"),grouping:g(u,"Grouping"),title:g(u,"Chart title"),data:g(u,"Chart data"),dataHint:g(u,"chart.dataHint"),preview:g(u,"Preview")}}function Ve(u,t){let i=N(t?"Change Chart Type":"Insert Chart","dve-format-dialog dve-chart-dialog");_();let a=document.createElement("office-ui-chart-ex-options"),r=v("OK",!0);oe();let l=document.createElement("office-ui-chart-picker");l.changeOnly=t;let n=document.createElement("p");n.setAttribute("role","status");let m=document.createElement("p");m.setAttribute("role","note"),m.className="dve-chart-note";let d=()=>{m.textContent=S(l.value.type)==="regionMap"?g(p,"chart.mapNotice"):""};l.addEventListener("office-chart-change",d);let o=v("Cancel"),c=v("OK",!0),p="en",e,s=()=>{F(i,!1),i.replaceChildren(),e=void 0,z(u.view())};return r.addEventListener("click",s),a.addEventListener("office-chart-ex-edit",h=>{let E=u.view();if(E){try{w(E,B=>$(B,b=>I(b,h.detail.action))),n.textContent=""}catch{n.textContent=g(p,"chart.readOnly")}a.space=A(E.state)?.chart.chartExSpace}}),o.addEventListener("click",s),q(i,s),c.addEventListener("click",()=>{let h=u.view(),{type:E,grouping:B,title:b}=l.value;if(h?.editable)if(t)he(h,E,B);else{let R=S(E),W=b.trim()?{title:b.trim()}:{},ge=R?P(R,W):T(U(E,B),W),K=Z(h.state,te(ge));K&&h.dispatch(K)}s()}),l.drawPreview=(h,E,B)=>{try{let b=ye(h,B,e);return ie(b,E.width,E.height,u.theme()).svg??""}catch{return""}},{element:i,close:s,setLocale(h){p=h},get isOpen(){return j(i)},open(){let h=u.view();if(!h?.editable)return;let E=t?A(h.state):void 0;if(t&&E?.editable&&E.chart.chartExSpace){a.space=E.chart.chartExSpace,a.locale=p,n.textContent="",i.replaceChildren(a,n,f(r)),M(i,p),F(i,!0),r.focus();return}t&&!E?.editable?(n.textContent=g(p,"chart.readOnly"),i.replaceChildren(n,f(o))):(e=E?.chart,l.types=[...de,...t?[]:Ce].map(([B,b])=>({id:B,label:g(p,b)})),l.groupings=ce.map(([B,b])=>({id:B,label:g(p,b)})),l.groupedTypes=[...pe],l.labels=Me(p),l.value=e?{...Ee(e),title:e.title??""}:{type:"column",grouping:"clustered",title:g(p,"Chart title")},d(),i.replaceChildren(l,m,f(o,c))),M(i,p),F(i,!0),(t&&!e?o:c).focus()}}}function Ge(u){let t=N("Edit Data","dve-format-dialog dve-chart-data-dialog");me(),_();let i=document.createElement("office-ui-chart-ex-options"),a=document.createElement("office-ui-chart-data-sheet"),r=document.createElement("p");r.setAttribute("role","status");let l=v("OK",!0),n="en",m=()=>{F(t,!1),t.replaceChildren(),z(u.view())};return l.addEventListener("click",m),q(t,m),a.addEventListener("office-chart-data-change",d=>{let o=u.view(),{edits:c}=d.detail;if(!o)return;try{w(o,s=>ue(s,c)),r.textContent=""}catch{r.textContent=g(n,"chart.readOnly")}i.space=A(o.state)?.chart.chartExSpace;let p=A(o.state)?.chart,e=y(p);e&&(a.data=e)}),i.addEventListener("office-chart-ex-edit",d=>{let o=u.view();if(!o)return;try{w(o,p=>$(p,e=>I(e,d.detail.action))),r.textContent=""}catch{r.textContent=g(n,"chart.readOnly")}i.space=A(o.state)?.chart.chartExSpace;let c=y(A(o.state)?.chart);c&&(a.data=c)}),{element:t,close:m,setLocale(d){n=d},get isOpen(){return j(t)},open(){let d=u.view();if(!d?.editable)return;let o=y(A(d.state)?.chart);if(!o)r.textContent=g(n,"chart.readOnly"),t.replaceChildren(r,f(l));else{a.labels=$e(n),a.locale=n,a.data=o;let c=A(d.state)?.chart;i.space=c?.chartExSpace,i.locale=n,a.disabled=!!c?.chartExSpace?.chartData.externalData&&!c.workbookPartName,r.textContent=a.disabled?g(n,"chart.readOnly"):"",t.replaceChildren(...c?.chartExSpace?[i]:[],a,r,f(l))}M(t,n),ee(r,n),F(t,!0),l.focus()}}}export{Ge as createChartDataDialog,Ve as createChartTypeDialog};
