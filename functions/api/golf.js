// Cloudflare Pages Function: API key lives only in the encrypted GOLF_API_KEY binding.
const origin = "https://mrrunewinger-lgtm.github.io";
const response = (data,status=200,cacheable=false) => Response.json(data,{
  status,headers:{"Access-Control-Allow-Origin":origin,"Cache-Control":cacheable?"public, max-age=3600":"no-store"}
});
export async function onRequestGet({request,env}) {
  const p=new URL(request.url).searchParams;
  const q=(p.get("q")||"").trim(), id=p.get("id");
  if(id!==null ? !/^[a-zA-Z0-9_-]{1,32}$/.test(id) : q.length<3||q.length>100)
    return response({error:"Ugyldig søk."},400);
  if(!env.GOLF_API_KEY)return response({error:"API-nøkkel mangler i Cloudflare."},503);
  const upstream="https://api.golfcourseapi.com/v1/"+(id
    ?"courses/"+encodeURIComponent(id)
    :"search?query="+encodeURIComponent(q));
  const cacheUrl=new URL(request.url);
  cacheUrl.search="";
  cacheUrl.searchParams.set(id?"id":"q",id||q.toLowerCase());
  cacheUrl.searchParams.set("revision","5");
  const cacheKey=new Request(cacheUrl.toString());
  const cache=caches.default;
  try{const hit=await cache.match(cacheKey);if(hit)return hit}catch{}
  const controller=new AbortController();
  const timeout=setTimeout(()=>controller.abort(),12000);
  try {
    const r=await fetch(upstream,{headers:{Authorization:"Bearer "+env.GOLF_API_KEY,Accept:"application/json"},signal:controller.signal});
    if(!r.ok){
      const error=r.status===429?"Banetjenestens søkegrense er nådd. Prøv senere."
        :r.status===401||r.status===403?"API-nøkkelen ble avvist av banetjenesten."
        :r.status===404?"Banen finnes ikke i banetjenesten."
        :"Banetjenesten svarte med feil (HTTP "+r.status+").";
      return response({error},r.status);
    }
    let data=await r.json();
    // Older upstream deployments accept search_query instead of query.
    if(!id && (!Array.isArray(data?.courses) || data.courses.length===0)){
      const retry=await fetch("https://api.golfcourseapi.com/v1/search?search_query="+encodeURIComponent(q),{
        headers:{Authorization:"Bearer "+env.GOLF_API_KEY,Accept:"application/json"},signal:controller.signal
      });
      if(retry.ok){const alternative=await retry.json();if(Array.isArray(alternative?.courses))data=alternative;}
      else if(retry.status===429)return response({error:"Banetjenestens søkegrense er nådd. Prøv senere."},429);
    }
    if(id ? !data?.course||typeof data.course!=="object" : !Array.isArray(data?.courses))
      return response({error:"Uventet svarformat fra banetjenesten."},502);
    const result=response(data,200,true);
    try{await cache.put(cacheKey,result.clone())}catch{}
    return result;
  }catch{return response({error:"Kunne ikke nå banetjenesten. Prøv igjen."},502)}
  finally{clearTimeout(timeout)}
}
