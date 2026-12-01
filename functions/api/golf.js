export async function onRequestGet({request,env}) {
 const allowedOrigin = "https://mrrunewinger-lgtm.github.io";
 const out=(data,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"no-store","Access-Control-Allow-Origin":allowedOrigin}});
 if(!env.GOLF_API_KEY)return out({error:"API-nøkkel mangler i Cloudflare."},503);
 const p=new URL(request.url).searchParams,q=(p.get("q")||"").trim(),id=p.get("id");
 if(id?!/^[a-zA-Z0-9_-]{1,32}$/.test(id):q.length<3||q.length>100)return out({error:"Ugyldig søk."},400);
 const url="https://api.golfcourseapi.com/v1/"+(id?"courses/"+encodeURIComponent(id):"search?query="+encodeURIComponent(q));
 try{
 const cacheKey=new Request(url+"&revision=3"),cache=caches.default;
 const hit=await cache.match(cacheKey);if(hit)return hit;
 const r=await fetch(url,{headers:{Authorization:"Bearer "+env.GOLF_API_KEY,Accept:"application/json"}});
 if(!r.ok)return out({error:r.status===429?"Dagskvoten er brukt opp.":r.status===401?"API-nøkkelen ble avvist.":"Banetjenesten svarte med feil "+r.status},r.status);
 let data=await r.json(); if(!id && (!Array.isArray(data.courses)||data.courses.length===0)){const retry=await fetch("https://api.golfcourseapi.com/v1/search?search_query="+encodeURIComponent(q),{headers:{Authorization:"Bearer "+env.GOLF_API_KEY,Accept:"application/json"}});if(retry.ok){const alt=await retry.json();if(Array.isArray(alt.courses))data=alt;}} if(!id&&!Array.isArray(data.courses))return out({error:"Uventet svarformat fra banetjenesten."},502);
 const response=Response.json(data,{headers:{"Cache-Control":"public, max-age=3600","Access-Control-Allow-Origin":allowedOrigin}});
 try{await cache.put(cacheKey,response.clone())}catch{}
 return response;
 }catch{return out({error:"Kunne ikke nå banetjenesten."},502)}
}