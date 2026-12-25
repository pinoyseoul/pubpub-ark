const SCRIPT_PATH = '/__pubpub_ark/fix.js';

/**
 * Rewrites ONLY <head> meta tags (which React does not hydrate) and appends a
 * same-origin deferred script right before </body> (outside #root) so React 17
 * hydration never sees a DOM mismatch while clickable ARK links are fixed cleanly.
 *
 * External 10.xxxx DOIs are left 100% untouched.
 */
export const rewritePubPubHtml = (html: string): { body: string; modified: boolean } => {
	if (!html.includes('ark:')) {
		return { body: html, modified: false };
	}

	let out = html;

	// 1. Replace <meta name="citation_doi" content="doi:ark:..."> with citation_ark + dc.identifier
	out = out.replace(
		/<meta\b[^>]*\bname=["']citation_doi["'][^>]*\bcontent=["'](?:doi:)?(ark:[^"']+)["'][^>]*\/?>/gi,
		'<meta name="citation_ark" content="$1" /><meta property="dc.identifier" content="$1" />',
	);
	out = out.replace(
		/<meta\b[^>]*\bcontent=["'](?:doi:)?(ark:[^"']+)["'][^>]*\bname=["']citation_doi["'][^>]*\/?>/gi,
		'<meta name="citation_ark" content="$1" /><meta property="dc.identifier" content="$1" />',
	);

	// 2. Strip "doi:" prefix from dc.identifier when it holds an ARK
	out = out.replace(
		/(<meta\b[^>]*\bproperty=["']dc\.identifier["'][^>]*\bcontent=["'])doi:(ark:[^"']+)(["'][^>]*\/?>)/gi,
		'$1$2$3',
	);
	out = out.replace(
		/(<meta\b[^>]*\bcontent=["'])doi:(ark:[^"']+)(["'][^>]*\bproperty=["']dc\.identifier["'][^>]*\/?>)/gi,
		'$1$2$3',
	);

	// 3. Remove invalid prism.doi tags when value is an ARK
	out = out.replace(
		/<meta\b[^>]*\bproperty=["']prism\.doi["'][^>]*\bcontent=["'](?:doi:)?ark:[^"']+["'][^>]*\/?>/gi,
		'',
	);
	out = out.replace(
		/<meta\b[^>]*\bcontent=["'](?:doi:)?ark:[^"']+["'][^>]*\bproperty=["']prism\.doi["'][^>]*\/?>/gi,
		'',
	);

	// 4. Inject same-origin deferred client link rewriter outside #root
	if (!out.includes(SCRIPT_PATH) && out.includes('</body>')) {
		out = out.replace('</body>', `<script src="${SCRIPT_PATH}" defer></script></body>`);
	}

	return { body: out, modified: out !== html };
};

/**
 * Generates the tiny same-origin client script served at /__pubpub_ark/fix.js.
 * Rewrites stock PubPub's hardcoded https://doi.org/ark:... links to the configured
 * ARK resolver base URL (e.g. https://n2t.net/ark:...) after React hydration and on
 * dynamic modal/panel mounts (PubDetails, CitationsModal).
 */
export const buildClientFixScript = (resolverBaseUrl: string): string => {
	const safeBase = JSON.stringify(resolverBaseUrl.replace(/\/+$/, ''));
	return `(function(){
  var BASE=${safeBase};
  var PREFIX="https://doi.org/ark:";
  function fixLink(a){
    var href=a.getAttribute("href");
    if(!href||href.toLowerCase().indexOf(PREFIX)!==0)return;
    var ark=href.slice("https://doi.org/".length);
    a.setAttribute("href",BASE+"/"+ark);
    var txt=(a.textContent||"").trim();
    if(txt.toLowerCase().indexOf(PREFIX)===0){
      a.textContent=ark;
    }
  }
  function scan(root){
    if(!root||!root.querySelectorAll)return;
    var links=root.querySelectorAll('a[href^="https://doi.org/ark:"],a[href^="https://doi.org/ARK:"]');
    for(var i=0;i<links.length;i++)fixLink(links[i]);
  }
  function init(){
    scan(document);
    if(typeof MutationObserver!=="undefined"&&document.body){
      new MutationObserver(function(muts){
        for(var i=0;i<muts.length;i++){
          var added=muts[i].addedNodes;
          for(var j=0;j<added.length;j++){
            var n=added[j];
            if(n.nodeType===1){
              if(n.tagName==="A")fixLink(n);
              else scan(n);
            }
          }
        }
      }).observe(document.body,{childList:true,subtree:true});
    }
  }
  if(document.readyState==="loading"){
    document.addEventListener("DOMContentLoaded",init);
  }else{
    init();
  }
})();
`;
};
