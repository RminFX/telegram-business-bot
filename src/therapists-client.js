export const therapistsScript = `
document.querySelector('#therapists-load').addEventListener('click',loadTherapists);
api('/api/admin/business-settings').then((data)=>{document.querySelector('#therapist-mode').value=data.settings.therapist_selection||'owner'}).catch(()=>{});
document.querySelector('#therapist-mode-form').addEventListener('submit',async(event)=>{event.preventDefault();try{await api('/api/admin/business-settings',{method:'PUT',body:JSON.stringify({therapist_selection:document.querySelector('#therapist-mode').value})});status.textContent=adminText('تنظیم انتخاب ماساژور ذخیره شد.',"Therapist selection setting saved.")}catch(error){status.textContent=error.message}});
async function loadTherapists(){
  try{
    const [data,branches,services,settings]=await Promise.all([api('/api/admin/therapists'),api('/api/admin/branches'),api('/api/admin/services?include_inactive=1'),api('/api/admin/business-settings')]);
    document.querySelector('#therapist-mode').value=settings.settings.therapist_selection||'owner';
    const container=document.querySelector('#therapists-list');container.replaceChildren();
    function formFor(therapist){
      const form=document.createElement('form'),nameLabel=document.createElement('label'),name=document.createElement('input');nameLabel.textContent=adminText('نام ماساژور',"Therapist name");name.required=true;name.maxLength=100;name.value=therapist.name||'';nameLabel.append(name);form.append(nameLabel);
      const activeLabel=document.createElement('label'),active=document.createElement('input');active.type='checkbox';active.checked=therapist.active!==0;activeLabel.append(active,document.createTextNode(adminText(' فعال'," Active")));form.append(activeLabel);
      const fields=[];for(const [title,items,key] of [[adminText('شعبه‌ها',"Branches"),branches.branches,'branch_ids'],[adminText('خدمات',"Services"),services.services,'service_ids']]){const group=document.createElement('details'),heading=document.createElement('summary'),hint=document.createElement('p');heading.textContent=title;hint.textContent=adminText('اگر هیچ گزینه‌ای انتخاب نشود، همه موارد مجازند.',"If no options are selected, all are allowed.");group.append(heading,hint);const checks=[];for(const item of items){const label=document.createElement('label'),box=document.createElement('input');box.type='checkbox';box.checked=Array.isArray(therapist[key])&&therapist[key].includes(item.id);label.append(box,document.createTextNode(' '+item.name+(item.active?'':adminText(' (غیرفعال)'," (inactive)"))));group.append(label);checks.push([item.id,box])}form.append(group);fields.push([key,checks])}
      const save=document.createElement('button');save.textContent=adminText('ذخیره',"Save");form.append(save);form.addEventListener('submit',async(event)=>{event.preventDefault();const payload={name:name.value,active:active.checked?1:0};if(therapist.id)payload.id=therapist.id;for(const [key,checks] of fields)payload[key]=checks.filter((entry)=>entry[1].checked).map((entry)=>entry[0]);save.disabled=true;try{await api('/api/admin/therapists',{method:therapist.id?'PATCH':'POST',body:JSON.stringify(payload)});await loadTherapists();status.textContent=adminText('ماساژور ذخیره شد.',"Therapist saved.")}catch(error){status.textContent=error.message;save.disabled=false}});return form;
    }
    const create=document.createElement('details'),createHeading=document.createElement('summary');createHeading.textContent=adminText('افزودن ماساژور',"Add therapist");create.append(createHeading,formFor({}));container.append(create);
    for(const therapist of data.therapists){const details=document.createElement('details'),heading=document.createElement('summary');heading.textContent=therapist.name+' — '+(therapist.active?adminText('فعال',"Active"):adminText('غیرفعال',"Inactive"));details.append(heading,formFor(therapist));container.append(details)}
  }catch(error){status.textContent=error.message}
}
`;
