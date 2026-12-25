import{b as W}from"./DWJGKBJF.js";import{a as b,b as U}from"./LOCJX5TR.js";import{b as T,d as q}from"./7LNQAB4K.js";import{a as A}from"./PO5HA77I.js";import"./F4CZBV4A.js";import{J as P,K as j,L as z,P as N,l as I,m as O,n as L,o as F}from"./XJFLWAZW.js";import{f as c}from"./DRATAJNX.js";import"./W6QK4MU5.js";import"./JEHN3IFY.js";import"./4NTTBJ2S.js";import"./4WR3M6MT.js";import"./AQ64BVS7.js";import"./VEL3MWQS.js";import{g as v,h as $,k as M,l as y,o as S}from"./Y7QWONCA.js";import"./VDOO5RXB.js";import"./MNSOM234.js";import"./UBX72YQ5.js";import"./RVD4IDIC.js";import{b as l,f as d}from"./5C7XULRA.js";import{a as k,b as w}from"./HPT6BBQU.js";import"./6CY2GSPT.js";import"./227GOJ4F.js";import"./EAHOEAIH.js";import"./K35ZFDXT.js";import"./CV5ADW2Z.js";import{hd as f}from"./4SJCSHNZ.js";import"./GVKDMBLP.js";import"./Y4GBFM6C.js";import"./QQ6E5KSS.js";import"./ZHXBJPSN.js";import"./NECMSA3Q.js";import"./IBRD6WMM.js";import"./K2VQH6LW.js";import"./P4UBZZDL.js";import"./RKADTI5I.js";import"./IVCQA56E.js";import"./BNTRLYNQ.js";import"./ZSOXUBNF.js";import"./V2KEP256.js";import"./HMJI3FYI.js";import"./6HBG7LLQ.js";import"./XJADNRXL.js";import"./TFSK6YCG.js";import"./6EAHAM7U.js";import"./ID5BJTFW.js";import"./DRHIO45N.js";import"./5DSTU5PN.js";import"./6EN7WWFQ.js";import"./OB6SQB3C.js";import"./Y4KSPCO2.js";import"./BCB4IQBV.js";import"./POCYV3BA.js";import"./HESF4YNR.js";import"./Q2TIT22Q.js";import"./4XVIHAN6.js";import"./HOCVHMUN.js";import"./HQUHOM4U.js";import"./IE4XX5GD.js";import"./OG3YCRFZ.js";import"./WVO4DMLA.js";import"./HU6FIZN6.js";import"./M5JATEYU.js";import"./6CO7SMW6.js";import"./IAN7JBBR.js";import"./V6QR7DDW.js";import"./TOMXDZZS.js";import"./ELI7NQTW.js";import"./KW5AJLYC.js";import"./GIBQ3HHB.js";import"./6AS6FRMW.js";import"./UT4337JZ.js";import"./PZFOZL65.js";import"./QZI36P5E.js";import"./DFGVOFOQ.js";import"./CD6FD27Z.js";import"./GTXINLME.js";function H(u,t){let i=T(P(u),{...t?{theme:t}:{},advanced:!0}),{axisOptions:a,seriesOptions:n,...r}=i;return{...r,element(s){let E=i.element(s);return{...E,support:{...E.support,secondaryAxis:!1}}}}}var V=[["","Automatic"],["hundreds","Hundreds"],["thousands","Thousands"],["millions","Millions"],["billions","Billions"]];function x(u,t,i,a,n){return l`<label
		>${u.t(t)}<select
			aria-label=${u.t(t)}
			.value=${c(i)}
			?disabled=${u.disabled}
			@change=${r=>n(r.target.value)}
			>${a.map(([r,s])=>l`<option value=${r}>${u.t(s)}</option>`)}</select
		></label
	>`}function g(u,t,i,a){return l`<label
		>${u.t(t)}<input
			type="text"
			aria-label=${u.t(t)}
			.value=${c(i)}
			?disabled=${u.disabled}
			@change=${n=>a(n.target.value)}
	/></label>`}function _(u,t,i){let a=t.plotArea.axes[i];if(!a)return d;let n=s=>u.send({op:"axisOptions",axisIndex:i,edit:s}),r=a.scaling?.kind==="val";return l`${u.check("Visible",!a.hidden,s=>n({visible:s}))}${g(u,"Axis title",a.title?.tx?.value??a.title?.tx?.rich?.text??"",s=>n({title:s.trim()||null}))}${u.check("Major gridlines",!!a.majorGridlines,s=>n({majorGridlines:s}))}${u.check("Minor gridlines",!!a.minorGridlines,s=>n({minorGridlines:s}))}${r?l`${g(u,"Number format",a.numberFormat?.formatCode??"",s=>n({numberFormat:s.trim()?{formatCode:s.trim(),sourceLinked:!1}:null}))}${a.units?.unit==="percentage"?d:x(u,"Display units",a.units?.unit??"",V,s=>n({units:s||null}))}`:d}`}function Q(u,t,i){let a=t.plotArea.series[i];if(!a||a.ownerIndex!==void 0)return d;let n=a.layoutProperties,r=F(t),s=g(u,"Series name",a.tx?.value??a.tx?.rich?.text??"",e=>u.send({op:"seriesName",seriesIndex:i,name:e})),E=r==="clusteredColumn"||r==="pareto"?l`${u.check("By category",!!n?.aggregation,e=>u.send({op:"binning",seriesIndex:i,binning:e?"category":{...n?.binning}}))}${n?.aggregation?d:["overflow","underflow"].map(e=>u.number(e==="overflow"?"Overflow bin":"Underflow bin",typeof n?.binning?.[e]=="number"?n.binning[e]:void 0,o=>u.send({op:"binning",seriesIndex:i,binning:{...n?.binning,[e]:o??"auto"}})))}`:d,p=t.plotArea.axes.findIndex(e=>e.scaling?.kind==="cat"),B=r==="funnel"&&p>=0?u.number("Gap width",(()=>{let e=t.plotArea.axes[p].scaling;return e?.kind==="cat"&&typeof e.gapWidth=="number"?Math.round(e.gapWidth*100):void 0})(),e=>{e!==void 0&&(e<0||e>500)||u.send({op:"axis",axisIndex:p,edit:{scaling:{kind:"cat",gapWidth:e===void 0?"auto":e/100}}})}):d,m=n?.geography,C=r==="regionMap"?l`<fieldset
					><legend>${u.t("Map")}</legend>${m?l`${x(u,"Map projection",m.projectionType??"auto",[["auto","Automatic"],...z.map(e=>[e,e.charAt(0).toUpperCase()+e.slice(1)])],e=>u.send({op:"regionMap",seriesIndex:i,options:{projectionType:e}}))}${x(u,"Map area",m.viewedRegionType??"auto",[["auto","Automatic"],["dataOnly","Only regions with data"],["world","World"]],e=>u.send({op:"regionMap",seriesIndex:i,options:{viewedRegionType:e}}))}`:d}${x(u,"Map labels",n?.regionLabelLayout??"auto",[["auto","Automatic"],["none","None"],["bestFitOnly","Best fit only"],["showAll","Show all"]],e=>u.send({op:"regionMap",seriesIndex:i,options:{regionLabelLayout:e}}))}${m?.geoCacheXml?d:l`<p role="note">
									${u.t("Map outlines here are approximate. Office draws a new map only after it adds map data through its online service.")}
								</p>`}</fieldset
				>`:d;return l`${s}${E}${B}${C}`}var K=["Chart title","Chart type","Series","Add series","Remove series","Connector lines","Subtotal points","Bin size","Bin count","Parent labels","None","Banner","Overlapping","Mean line","Mean marker","Outliers","Inner points","Quartile method","Inclusive","Exclusive","Axis","Minimum","Maximum","Major unit","Minor unit","Show tick labels","Point label","Show value","Waterfall","Histogram","Box and Whisker","Treemap","Sunburst","Funnel","Map","Series name","Pareto line","Visible","Axis title","Major gridlines","Minor gridlines","Number format","Display units","Category axis","Value axis","Percentage axis","Automatic","Hundreds","Thousands","Millions","Billions","By category","Overflow bin","Underflow bin","Gap width","Map projection","Map area","Map labels","Mercator","Miller","Robinson","Albers","Only regions with data","World","Best fit only","Show all","Pareto","Map outlines here are approximate. Office draws a new map only after it adds map data through its online service."],G={en:K,de:["Diagrammtitel","Diagrammtyp","Datenreihe","Datenreihe hinzuf\xFCgen","Datenreihe entfernen","Verbindungslinien","Zwischensummenpunkte","Klassenbreite","Klassenanzahl","\xDCbergeordnete Beschriftungen","Keine","Banner","\xDCberlappend","Mittelwertlinie","Mittelwertmarkierung","Ausrei\xDFer","Innere Punkte","Quartilmethode","Inklusiv","Exklusiv","Achse","Minimum","Maximum","Haupteinheit","Hilfseinheit","Teilstrichbeschriftungen anzeigen","Datenpunktbeschriftung","Wert anzeigen","Wasserfall","Histogramm","Kastengrafik","Treemap","Sunburst","Trichter","Karte","Datenreihenname","Pareto-Linie","Sichtbar","Achsentitel","Hauptgitternetzlinien","Hilfsgitternetzlinien","Zahlenformat","Anzeigeeinheiten","Rubrikenachse","Gr\xF6\xDFenachse","Prozentachse","Automatisch","Hunderter","Tausender","Millionen","Milliarden","Nach Kategorie","\xDCberlaufklasse","Unterlaufklasse","Abstandsbreite","Kartenprojektion","Kartenbereich","Kartenbeschriftungen","Mercator","Miller","Robinson","Albers","Nur Regionen mit Daten","Welt","Nur optimale Anpassung","Alle anzeigen","Pareto","Die Kartenumrisse sind hier angen\xE4hert. Office zeichnet eine neue Karte erst, nachdem es \xFCber seinen Onlinedienst Kartendaten hinzugef\xFCgt hat."],fr:["Titre du graphique","Type de graphique","S\xE9rie","Ajouter une s\xE9rie","Supprimer la s\xE9rie","Lignes de connexion","Points de sous-total","Largeur de classe","Nombre de classes","\xC9tiquettes parentes","Aucune","Banni\xE8re","Superpos\xE9es","Ligne de moyenne","Marqueur de moyenne","Valeurs aberrantes","Points internes","M\xE9thode des quartiles","Inclusive","Exclusive","Axe","Minimum","Maximum","Unit\xE9 principale","Unit\xE9 secondaire","Afficher les \xE9tiquettes de graduation","\xC9tiquette de point","Afficher la valeur","Cascade","Histogramme","Bo\xEEte \xE0 moustaches","Compartimentage","Rayons de soleil","Entonnoir","Carte","Nom de la s\xE9rie","Courbe de Pareto","Visible","Titre de l\u2019axe","Quadrillage principal","Quadrillage secondaire","Format de nombre","Unit\xE9s d\u2019affichage","Axe des abscisses","Axe des ordonn\xE9es","Axe des pourcentages","Automatique","Centaines","Milliers","Millions","Milliards","Par cat\xE9gorie","Classe de d\xE9passement sup\xE9rieur","Classe de d\xE9passement inf\xE9rieur","Largeur de l\u2019intervalle","Projection cartographique","Zone cartographique","\xC9tiquettes de carte","Mercator","Miller","Robinson","Albers","Uniquement les r\xE9gions avec des donn\xE9es","Monde","Ajustement optimal uniquement","Afficher tout","Pareto","Les contours de la carte sont approximatifs ici. Office ne dessine une nouvelle carte qu\u2019apr\xE8s y avoir ajout\xE9 des donn\xE9es cartographiques via son service en ligne."],es:["T\xEDtulo del gr\xE1fico","Tipo de gr\xE1fico","Serie","Agregar serie","Quitar serie","L\xEDneas de conexi\xF3n","Puntos de subtotal","Ancho del intervalo","N\xFAmero de intervalos","Etiquetas principales","Ninguna","Banda","Superpuestas","L\xEDnea de media","Marcador de media","Valores at\xEDpicos","Puntos internos","M\xE9todo de cuartiles","Inclusivo","Exclusivo","Eje","M\xEDnimo","M\xE1ximo","Unidad principal","Unidad secundaria","Mostrar etiquetas de graduaci\xF3n","Etiqueta de punto","Mostrar valor","Cascada","Histograma","Cajas y bigotes","Rect\xE1ngulos","Proyecci\xF3n solar","Embudo","Mapa","Nombre de la serie","L\xEDnea de Pareto","Visible","T\xEDtulo del eje","L\xEDneas de divisi\xF3n principales","L\xEDneas de divisi\xF3n secundarias","Formato de n\xFAmero","Unidades de visualizaci\xF3n","Eje de categor\xEDas","Eje de valores","Eje de porcentaje","Autom\xE1tico","Centenas","Miles","Millones","Miles de millones","Por categor\xEDa","Discretizaci\xF3n de desbordamiento","Discretizaci\xF3n de subdesbordamiento","Ancho del intervalo","Proyecci\xF3n de mapa","\xC1rea del mapa","Etiquetas de mapa","Mercator","Miller","Robinson","Albers","Solo regiones con datos","Mundo","Solo mejor ajuste","Mostrar todo","Pareto","Aqu\xED los contornos del mapa son aproximados. Office dibuja un mapa nuevo solo despu\xE9s de a\xF1adirle datos de mapa mediante su servicio en l\xEDnea."],"zh-CN":["\u56FE\u8868\u6807\u9898","\u56FE\u8868\u7C7B\u578B","\u7CFB\u5217","\u6DFB\u52A0\u7CFB\u5217","\u5220\u9664\u7CFB\u5217","\u8FDE\u63A5\u7EBF","\u5C0F\u8BA1\u6570\u636E\u70B9","\u7BB1\u5BBD\u5EA6","\u7BB1\u6570\u91CF","\u7236\u7EA7\u6807\u7B7E","\u65E0","\u6A2A\u5E45","\u91CD\u53E0","\u5E73\u5747\u503C\u7EBF","\u5E73\u5747\u503C\u6807\u8BB0","\u5F02\u5E38\u503C","\u5185\u90E8\u6570\u636E\u70B9","\u56DB\u5206\u4F4D\u6570\u65B9\u6CD5","\u5305\u542B","\u4E0D\u5305\u542B","\u5750\u6807\u8F74","\u6700\u5C0F\u503C","\u6700\u5927\u503C","\u4E3B\u8981\u5355\u4F4D","\u6B21\u8981\u5355\u4F4D","\u663E\u793A\u523B\u5EA6\u6807\u7B7E","\u6570\u636E\u70B9\u6807\u7B7E","\u663E\u793A\u6570\u503C","\u7011\u5E03\u56FE","\u76F4\u65B9\u56FE","\u7BB1\u5F62\u56FE","\u6811\u72B6\u56FE","\u65ED\u65E5\u56FE","\u6F0F\u6597\u56FE","\u5730\u56FE","\u7CFB\u5217\u540D\u79F0","\u6392\u5217\u7EBF","\u53EF\u89C1","\u5750\u6807\u8F74\u6807\u9898","\u4E3B\u8981\u7F51\u683C\u7EBF","\u6B21\u8981\u7F51\u683C\u7EBF","\u6570\u5B57\u683C\u5F0F","\u663E\u793A\u5355\u4F4D","\u5206\u7C7B\u8F74","\u6570\u503C\u8F74","\u767E\u5206\u6BD4\u8F74","\u81EA\u52A8","\u767E","\u5343","\u767E\u4E07","\u5341\u4EBF","\u6309\u7C7B\u522B","\u6EA2\u51FA\u7BB1","\u4E0B\u6EA2\u7BB1","\u95F4\u9699\u5BBD\u5EA6","\u5730\u56FE\u6295\u5F71","\u5730\u56FE\u533A\u57DF","\u5730\u56FE\u6807\u7B7E","\u58A8\u5361\u6258","\u7C73\u52D2","\u7F57\u5BBE\u68EE","\u963F\u5C14\u4F2F\u65AF","\u4EC5\u9650\u5305\u542B\u6570\u636E\u7684\u533A\u57DF","\u4E16\u754C","\u4EC5\u6700\u4F73\u5339\u914D","\u5168\u90E8\u663E\u793A","\u6392\u5217\u56FE","\u6B64\u5904\u7684\u5730\u56FE\u8F6E\u5ED3\u4E3A\u8FD1\u4F3C\u503C\u3002Office \u4EC5\u5728\u901A\u8FC7\u5176\u8054\u673A\u670D\u52A1\u6DFB\u52A0\u5730\u56FE\u6570\u636E\u540E\u624D\u4F1A\u7ED8\u5236\u65B0\u5730\u56FE\u3002"],ja:["\u30B0\u30E9\u30D5 \u30BF\u30A4\u30C8\u30EB","\u30B0\u30E9\u30D5\u306E\u7A2E\u985E","\u7CFB\u5217","\u7CFB\u5217\u306E\u8FFD\u52A0","\u7CFB\u5217\u306E\u524A\u9664","\u30B3\u30CD\u30AF\u30BF\u306E\u7DDA","\u5C0F\u8A08\u306E\u30C7\u30FC\u30BF\u8981\u7D20","\u30D3\u30F3\u306E\u5E45","\u30D3\u30F3\u306E\u6570","\u89AA\u30E9\u30D9\u30EB","\u306A\u3057","\u30D0\u30CA\u30FC","\u91CD\u306A\u308A","\u5E73\u5747\u7DDA","\u5E73\u5747\u30DE\u30FC\u30AB\u30FC","\u7279\u7570\u30DD\u30A4\u30F3\u30C8","\u5185\u5074\u306E\u30DD\u30A4\u30F3\u30C8","\u56DB\u5206\u4F4D\u6570\u8A08\u7B97","\u5305\u62EC\u7684\u306A\u4E2D\u592E\u5024","\u6392\u4ED6\u7684\u306A\u4E2D\u592E\u5024","\u8EF8","\u6700\u5C0F\u5024","\u6700\u5927\u5024","\u4E3B\u5358\u4F4D","\u88DC\u52A9\u5358\u4F4D","\u76EE\u76DB\u30E9\u30D9\u30EB\u3092\u8868\u793A","\u30C7\u30FC\u30BF\u8981\u7D20\u306E\u30E9\u30D9\u30EB","\u5024\u3092\u8868\u793A","\u30A6\u30A9\u30FC\u30BF\u30FC\u30D5\u30A9\u30FC\u30EB","\u30D2\u30B9\u30C8\u30B0\u30E9\u30E0","\u7BB1\u3072\u3052\u56F3","\u30C4\u30EA\u30FC\u30DE\u30C3\u30D7","\u30B5\u30F3\u30D0\u30FC\u30B9\u30C8","\u3058\u3087\u3046\u3054","\u30DE\u30C3\u30D7","\u7CFB\u5217\u540D","\u30D1\u30EC\u30FC\u30C8\u7DDA","\u8868\u793A","\u8EF8\u30E9\u30D9\u30EB","\u4E3B\u8EF8\u76EE\u76DB\u7DDA","\u88DC\u52A9\u76EE\u76DB\u7DDA","\u8868\u793A\u5F62\u5F0F","\u8868\u793A\u5358\u4F4D","\u9805\u76EE\u8EF8","\u5024\u8EF8","\u30D1\u30FC\u30BB\u30F3\u30C8\u8EF8","\u81EA\u52D5","\u767E","\u5343","\u767E\u4E07","\u5341\u5104","\u30AB\u30C6\u30B4\u30EA\u5225","\u30D3\u30F3\u306E\u30AA\u30FC\u30D0\u30FC\u30D5\u30ED\u30FC","\u30D3\u30F3\u306E\u30A2\u30F3\u30C0\u30FC\u30D5\u30ED\u30FC","\u8981\u7D20\u306E\u9593\u9694","\u5730\u56F3\u6295\u5F71\u6CD5","\u30DE\u30C3\u30D7 \u30A8\u30EA\u30A2","\u30DE\u30C3\u30D7 \u30E9\u30D9\u30EB","\u30E1\u30EB\u30AB\u30C8\u30EB\u56F3\u6CD5","\u30DF\u30E9\u30FC\u56F3\u6CD5","\u30ED\u30D3\u30F3\u30BD\u30F3\u56F3\u6CD5","\u30A2\u30EB\u30D9\u30EB\u30B9\u56F3\u6CD5","\u30C7\u30FC\u30BF\u306E\u3042\u308B\u5730\u57DF\u306E\u307F","\u4E16\u754C","\u53CE\u307E\u308B\u3082\u306E\u306E\u307F","\u3059\u3079\u3066\u8868\u793A","\u30D1\u30EC\u30FC\u30C8\u56F3","\u3053\u3053\u306B\u8868\u793A\u3055\u308C\u308B\u5730\u56F3\u306E\u8F2A\u90ED\u306F\u8FD1\u4F3C\u5024\u3067\u3059\u3002Office \u306F\u3001\u30AA\u30F3\u30E9\u30A4\u30F3 \u30B5\u30FC\u30D3\u30B9\u3067\u5730\u56F3\u30C7\u30FC\u30BF\u3092\u8FFD\u52A0\u3057\u305F\u5F8C\u306B\u306E\u307F\u65B0\u3057\u3044\u30DE\u30C3\u30D7\u3092\u63CF\u753B\u3057\u307E\u3059\u3002"],ko:["\uCC28\uD2B8 \uC81C\uBAA9","\uCC28\uD2B8 \uC885\uB958","\uACC4\uC5F4","\uACC4\uC5F4 \uCD94\uAC00","\uACC4\uC5F4 \uC81C\uAC70","\uC5F0\uACB0\uC120","\uBD80\uBD84\uD569 \uB370\uC774\uD130 \uC694\uC18C","\uACC4\uAE09\uAD6C\uAC04 \uB108\uBE44","\uACC4\uAE09\uAD6C\uAC04 \uC218","\uC0C1\uC704 \uB808\uC774\uBE14","\uC5C6\uC74C","\uBC30\uB108","\uACB9\uCE68","\uD3C9\uADE0\uC120","\uD3C9\uADE0 \uD45C\uC2DD","\uC774\uC0C1\uAC12","\uB0B4\uBD80 \uC694\uC18C","\uC0AC\uBD84\uC704\uC218 \uACC4\uC0B0","\uD3EC\uAD04 \uC911\uC559\uAC12","\uB2E8\uB3C5 \uC911\uC559\uAC12","\uCD95","\uCD5C\uC18C","\uCD5C\uB300","\uC8FC \uB2E8\uC704","\uBCF4\uC870 \uB2E8\uC704","\uB208\uAE08 \uB808\uC774\uBE14 \uD45C\uC2DC","\uB370\uC774\uD130 \uC694\uC18C \uB808\uC774\uBE14","\uAC12 \uD45C\uC2DC","\uD3ED\uD3EC","\uD788\uC2A4\uD1A0\uADF8\uB7A8","\uC0C1\uC790 \uC218\uC5FC","\uD2B8\uB9AC\uB9F5","\uC120\uBC84\uC2A4\uD2B8","\uAE54\uB54C\uAE30\uD615","\uC9C0\uB3C4","\uACC4\uC5F4 \uC774\uB984","\uD30C\uB808\uD1A0 \uC120","\uD45C\uC2DC","\uCD95 \uC81C\uBAA9","\uC8FC \uB208\uAE08\uC120","\uBCF4\uC870 \uB208\uAE08\uC120","\uD45C\uC2DC \uD615\uC2DD","\uD45C\uC2DC \uB2E8\uC704","\uD56D\uBAA9 \uCD95","\uAC12 \uCD95","\uBC31\uBD84\uC728 \uCD95","\uC790\uB3D9","\uBC31","\uCC9C","\uBC31\uB9CC","\uC2ED\uC5B5","\uD56D\uBAA9\uBCC4","\uC624\uBC84\uD50C\uB85C \uACC4\uAE09\uAD6C\uAC04","\uC5B8\uB354\uD50C\uB85C \uACC4\uAE09\uAD6C\uAC04","\uAC04\uACA9 \uB108\uBE44","\uC9C0\uB3C4 \uD22C\uC601\uBC95","\uC9C0\uB3C4 \uC601\uC5ED","\uC9C0\uB3C4 \uB808\uC774\uBE14","\uBA54\uB974\uCE74\uD1A0\uB974","\uBC00\uB7EC","\uB85C\uBE48\uC2A8","\uC54C\uBCA0\uB974\uC2A4","\uB370\uC774\uD130\uAC00 \uC788\uB294 \uC9C0\uC5ED\uB9CC","\uC804 \uC138\uACC4","\uAC00\uC7A5 \uC801\uD569\uD55C \uD56D\uBAA9\uB9CC","\uBAA8\uB450 \uD45C\uC2DC","\uD30C\uB808\uD1A0","\uC5EC\uAE30\uC758 \uC9C0\uB3C4 \uC724\uACFD\uC120\uC740 \uADFC\uC0AC\uCE58\uC785\uB2C8\uB2E4. Office\uB294 \uC628\uB77C\uC778 \uC11C\uBE44\uC2A4\uB97C \uD1B5\uD574 \uC9C0\uB3C4 \uB370\uC774\uD130\uB97C \uCD94\uAC00\uD55C \uD6C4\uC5D0\uB9CC \uC0C8 \uC9C0\uB3C4\uB97C \uADF8\uB9BD\uB2C8\uB2E4."]};function Z(u,t){return G[w(u)][K.indexOf(t)]??t}var X=`:host {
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
`,J=class extends S{static styles=M(X);static properties={space:{attribute:!1},locale:{type:String},disabled:y};seriesIndex=0;axisIndex=0;pointIndex=0;send(u){this.disabled||$(this,"office-chart-ex-edit",{action:u})}t(u){return Z(this.locale??"en",u)}check(u,t,i){return l`<label
			>${this.t(u)}<input
				type="checkbox"
				aria-label=${this.t(u)}
				.checked=${c(t??!1)}
				?disabled=${this.disabled}
				@change=${a=>i(a.target.checked)}
		/></label>`}number(u,t,i){return l`<label
			>${this.t(u)}<input
				type="number"
				aria-label=${this.t(u)}
				.value=${c(t===void 0?"":String(t))}
				?disabled=${this.disabled}
				@change=${a=>{let n=a.target,r=n.value===""?void 0:Number(n.value);(r===void 0||Number.isFinite(r))&&i(r)}}
		/></label>`}host(){return{t:u=>this.t(u),send:u=>this.send(u),disabled:this.disabled,check:(u,t,i)=>this.check(u,t,i),number:(u,t,i)=>this.number(u,t,i)}}render(){let u=this.space;if(!u)return d;let t=Math.min(this.seriesIndex,u.plotArea.series.length-1),i=u.plotArea.series[t];if(!i)return d;let a=i.layoutProperties,n=Math.min(this.axisIndex,Math.max(0,u.plotArea.axes.length-1)),r=u.plotArea.axes[n],s=F(u)??"waterfall",E={waterfall:"Waterfall",clusteredColumn:"Histogram",pareto:"Pareto",boxWhisker:"Box and Whisker",treemap:"Treemap",sunburst:"Sunburst",funnel:"Funnel",regionMap:"Map"},p=e=>r?.scaling?.kind==="val"&&typeof r.scaling[e]=="number"?r.scaling[e]:void 0,B=(e,o)=>this.send({op:"axis",axisIndex:n,edit:{scaling:{...r?.scaling?.kind==="val"?r.scaling:{kind:"val"},[e]:o??"auto"}}}),m=I(u).categories.length,C=i.dataLabels?.labels.find(e=>e.index===this.pointIndex);return l` <label
				>${this.t("Chart title")}<input
					type="text"
					aria-label=${this.t("Chart title")}
					.value=${c(u.title?.tx?.value??u.title?.tx?.rich?.text??"")}
					?disabled=${this.disabled}
					@change=${e=>this.send({op:"title",text:e.target.value||void 0})}
			/></label>
			<label
				>${this.t("Chart type")}<select
					aria-label=${this.t("Chart type")}
					.value=${c(s)}
					?disabled=${this.disabled}
					@change=${e=>this.send({op:"layout",layout:e.target.value})}
					>${L.filter(e=>e!=="regionMap"||s==="regionMap").map(e=>l`<option value=${e}>${this.t(E[e])}</option>`)}</select
				></label
			>
			<label
				>${this.t("Series")}<select
					aria-label=${this.t("Series")}
					.value=${c(String(t))}
					@change=${e=>{this.seriesIndex=Number(e.target.value),this.requestUpdate()}}
					>${u.plotArea.series.map((e,o)=>l`<option value=${o}>${e.ownerIndex!==void 0&&e.layoutId==="paretoLine"?this.t("Pareto line"):e.tx?.value??e.tx?.rich?.text??o+1}</option>`)}</select
				></label
			>
			<button
				?disabled=${this.disabled||s==="pareto"||!["boxWhisker","clusteredColumn"].includes(i.layoutId)}
				@click=${()=>this.send({op:"addSeries",name:`${this.t("Series")} ${u.plotArea.series.length+1}`,templateIndex:t})}
				>${this.t("Add series")}</button
			>
			<button
				?disabled=${this.disabled||u.plotArea.series.filter(e=>e.ownerIndex===void 0).length<2}
				@click=${()=>this.send({op:"removeSeries",seriesIndex:t})}
				>${this.t("Remove series")}</button
			>
			${Q(this.host(),u,t)}
			${i.layoutId==="waterfall"?l`<fieldset
							><legend>${this.t("Waterfall")}</legend>
							${this.check("Connector lines",a?.visibility?.connectorLines??!0,e=>this.send({op:"waterfall",seriesIndex:t,options:{connectorLines:e}}))}
							<label
								>${this.t("Subtotal points")}<input
									aria-label=${this.t("Subtotal points")}
									.value=${c((a?.subtotals??[]).join(", "))}
									?disabled=${this.disabled}
									@change=${e=>{let o=e.target.value,h=o.trim()?o.split(",").map(D=>Number(D.trim())):[];h.every(D=>Number.isSafeInteger(D)&&D>=0&&D<m)&&this.send({op:"waterfall",seriesIndex:t,options:{subtotals:h}})}} /></label
						></fieldset>`:d}
			${i.layoutId==="clusteredColumn"?l`<fieldset
							><legend>${this.t("Histogram")}</legend>${this.number("Bin size",a?.binning?.binSize,e=>{e!==void 0&&e>0&&this.send({op:"binning",seriesIndex:t,binning:{...a?.binning,binSize:e}})})}${this.number("Bin count",a?.binning?.binCount,e=>{if(e!==void 0&&Number.isSafeInteger(e)&&e>0){let{binSize:o,...h}=a?.binning??{};this.send({op:"binning",seriesIndex:t,binning:{...h,binCount:e}})}})}</fieldset
						>`:d}
			${i.layoutId==="treemap"?l`<label
							>${this.t("Parent labels")}<select
								aria-label=${this.t("Parent labels")}
								.value=${c(a?.parentLabelLayout??"banner")}
								?disabled=${this.disabled}
								@change=${e=>this.send({op:"parentLabels",seriesIndex:t,layout:e.target.value})}
								>${["none","banner","overlapping"].map((e,o)=>l`<option value=${e}>${this.t(["None","Banner","Overlapping"][o])}</option>`)}</select
							></label
						>`:d}
			${i.layoutId==="boxWhisker"?l`<fieldset
							><legend>${this.t("Box and Whisker")}</legend
							>${["meanLine","meanMarker","outliers","nonoutliers"].map((e,o)=>this.check(["Mean line","Mean marker","Outliers","Inner points"][o],a?.visibility?.[e],h=>this.send({op:"boxWhisker",seriesIndex:t,options:{[e]:h}})))}<label
								>${this.t("Quartile method")}<select
									aria-label=${this.t("Quartile method")}
									.value=${c(a?.statistics?.quartileMethod??"inclusive")}
									?disabled=${this.disabled}
									@change=${e=>this.send({op:"boxWhisker",seriesIndex:t,options:{quartileMethod:e.target.value}})}
									><option value="inclusive">${this.t("Inclusive")}</option
									><option value="exclusive">${this.t("Exclusive")}</option></select
								></label
							></fieldset
						>`:d}
			${u.plotArea.axes.length?l`<fieldset
							><legend>${this.t("Axis")}</legend
							><select
								aria-label=${this.t("Axis")}
								.value=${c(String(n))}
								@change=${e=>{this.axisIndex=Number(e.target.value),this.requestUpdate()}}
								>${u.plotArea.axes.map((e,o)=>l`<option value=${o}>${this.t(e.scaling?.kind==="cat"?"Category axis":e.units?.unit==="percentage"?"Percentage axis":"Value axis")} ${e.id??o+1}</option>`)}</select
							>${r?.scaling?.kind==="val"?l`${this.number("Minimum",p("min"),e=>B("min",e))}${this.number("Maximum",p("max"),e=>B("max",e))}${this.number("Major unit",p("majorUnit"),e=>{(e===void 0||e>0)&&B("majorUnit",e)})}${this.number("Minor unit",p("minorUnit"),e=>{(e===void 0||e>0)&&B("minorUnit",e)})}`:d}${this.check("Show tick labels",!!r?.tickLabels,e=>this.send({op:"tickLabels",axisIndex:n,visible:e}))}${_(this.host(),u,n)}</fieldset
						>`:d}
			<fieldset
				><legend>${this.t("Point label")}</legend
				><input
					type="number"
					min="0"
					max=${Math.max(0,m-1)}
					aria-label=${this.t("Point label")}
					.value=${c(String(this.pointIndex))}
					@change=${e=>{let o=Number(e.target.value);Number.isSafeInteger(o)&&o>=0&&o<m&&(this.pointIndex=o,this.requestUpdate())}}
				/>${this.check("Show value",C?.visibility?.value??i.dataLabels?.visibility?.value,e=>this.send({op:"pointLabel",seriesIndex:t,pointIndex:this.pointIndex,label:{...C,visibility:{...C?.visibility,value:e}}}))}</fieldset
			>`}},R=v("office-ui-chart-ex-options",()=>J);var Y=Object.keys(b),ee={de:["Daten","Kategorie hinzuf\xFCgen","Datenreihe hinzuf\xFCgen","Kat.","Datenreihe","Kategorie entfernen","Datenreihe entfernen","Kategorien","Datenreihe {number}","Kategorien {number}","{name}, Wert {number}","{series} Datenreihen \xB7 {categories} Kategorien","Eine Zahl eingeben"],fr:["Donn\xE9es","Ajouter une cat\xE9gorie","Ajouter une s\xE9rie","Cat.","S\xE9rie","Supprimer la cat\xE9gorie","Supprimer la s\xE9rie","Cat\xE9gories","S\xE9rie {number}","Cat\xE9gories {number}","Valeur {number} de {name}","{series} s\xE9ries \xB7 {categories} cat\xE9gories","Saisir un nombre"],es:["Datos","Agregar categor\xEDa","Agregar serie","Cat.","Serie","Quitar categor\xEDa","Quitar serie","Categor\xEDas","Serie {number}","Categor\xEDas {number}","Valor {number} de {name}","{series} series \xB7 {categories} categor\xEDas","Introduzca un n\xFAmero"],"zh-CN":["\u6570\u636E","\u6DFB\u52A0\u7C7B\u522B","\u6DFB\u52A0\u7CFB\u5217","\u7C7B\u522B","\u7CFB\u5217","\u5220\u9664\u7C7B\u522B","\u5220\u9664\u7CFB\u5217","\u7C7B\u522B","\u7CFB\u5217 {number}","\u7C7B\u522B {number}","{name} \u7684\u6570\u503C {number}","{series} \u4E2A\u7CFB\u5217 \xB7 {categories} \u4E2A\u7C7B\u522B","\u8BF7\u8F93\u5165\u6570\u5B57"],ja:["\u30C7\u30FC\u30BF","\u5206\u985E\u306E\u8FFD\u52A0","\u7CFB\u5217\u306E\u8FFD\u52A0","\u5206\u985E","\u7CFB\u5217","\u5206\u985E\u306E\u524A\u9664","\u7CFB\u5217\u306E\u524A\u9664","\u5206\u985E","\u7CFB\u5217 {number}","\u5206\u985E {number}","{name} \u306E\u5024 {number}","{series} \u7CFB\u5217 \xB7 {categories} \u5206\u985E","\u6570\u5024\u3092\u5165\u529B\u3057\u3066\u304F\u3060\u3055\u3044"],ko:["\uB370\uC774\uD130","\uD56D\uBAA9 \uCD94\uAC00","\uACC4\uC5F4 \uCD94\uAC00","\uD56D\uBAA9","\uACC4\uC5F4","\uD56D\uBAA9 \uC81C\uAC70","\uACC4\uC5F4 \uC81C\uAC70","\uD56D\uBAA9","\uACC4\uC5F4 {number}","\uD56D\uBAA9 {number}","{name} \uAC12 {number}","\uACC4\uC5F4 {series}\uAC1C \xB7 \uD56D\uBAA9 {categories}\uAC1C","\uC22B\uC790\uB97C \uC785\uB825\uD558\uC138\uC694"]};function ue(u){let t=k(u,["en","de","fr","es","zh-CN","ja","ko"],"en");return t==="en"?b:Object.fromEntries(Y.map((i,a)=>[i,ee[t][a]??b[i]]))}function xe(u){let t=u.host.ownerDocument;R(t.defaultView?.customElements),U(t.defaultView?.customElements),q(t.defaultView?.customElements);let i=t.createElement("aside");i.className="xve-chart-series-pane",i.hidden=!0;let a=t.createElement("office-ui-chart-ex-options"),n=t.createElement("office-ui-chart-data-sheet"),r=t.createElement("office-ui-chart-format-pane"),s=t.createElement("button");s.type="button";let E=t.createElement("p");E.setAttribute("role","status");let p=()=>{i.hidden=!0,u.grid()?.focus()};s.addEventListener("click",p),i.append(s,a,n,E,r);let B=()=>{if(i.hidden)return;let C=A(u),e=u.workbook();if(!C||!e)return p();a.space=C.drawing.chartExSpace,a.locale=u.locale(),a.disabled=u.readOnly()||!u.commands.isEnabled("chart.format-area"),r.source=H(C.drawing.chartExSpace,W(e)),r.locale=u.locale(),r.disabled=a.disabled,s.textContent=u.t("Close"),i.setAttribute("aria-label",u.t("Chart"));try{n.data=f(e,u.activeSheet(),C.index),n.disabled=a.disabled,n.labels=ue(u.locale()),n.locale=u.locale(),n.hidden=!1}catch{n.hidden=!0}},m=C=>{let e=A(u);if(!(!e||u.readOnly()||!u.commands.isEnabled("chart.format-area"))){try{u.session()?.editChartEx(u.activeSheet(),e.index,C),E.textContent=""}catch{E.textContent=u.t("This chart element cannot take that setting.")}B()}};return a.addEventListener("office-chart-ex-edit",C=>m(e=>N(e,C.detail.action))),n.addEventListener("office-chart-data-change",C=>m(e=>O(e,C.detail.edits))),r.addEventListener("office-chart-format-edit",C=>{let e=C.detail.intent;e&&m(o=>j(o,e))}),r.addEventListener("office-chart-format-target",C=>{r.target=C.detail.target}),r.addEventListener("office-chart-format-close",p),{element:i,refresh:B,open:()=>{!A(u)||u.readOnly()||(i.hidden=!1,E.textContent="",B())},relocalize:B}}export{xe as createChartExPane};
