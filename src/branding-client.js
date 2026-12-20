export const brandingScript = `
fetch('/api/branding').then((response)=>response.ok?response.json():null).then((branding)=>{
  if(!branding)return;
  if(branding.color&&branding.text_color){document.documentElement.style.setProperty('--brand-button-color',branding.color);document.documentElement.style.setProperty('--brand-button-text',branding.text_color)}
  if(branding.logo_url){const image=document.createElement('img');image.alt=branding.name||'لوگو';image.referrerPolicy='no-referrer';image.style.maxWidth='8rem';image.style.maxHeight='8rem';image.style.objectFit='contain';image.addEventListener('error',()=>image.remove());image.src=branding.logo_url;document.body.prepend(image)}
}).catch(()=>{});
`;
