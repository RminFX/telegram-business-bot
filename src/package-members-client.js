export const packageMembersScript = `
document.querySelector('#member-edit-load').addEventListener('click',loadMemberEditor);
async function loadMemberEditor(){
  if(!selectedWallet){status.textContent=adminText('ابتدا یک پکیج را از فهرست پکیج‌های خریداری‌شده انتخاب کنید.',"First select a package from the purchased packages list.");return}
  const packageId=selectedWallet,container=document.querySelector('#member-edit-list');
  try{
    const data=await api('/api/admin/package-wallets?package_id='+encodeURIComponent(packageId));if(selectedWallet!==packageId)return;container.replaceChildren();
    for(const member of data.all_members){
      const details=document.createElement('details'),heading=document.createElement('summary'),form=document.createElement('form');
      heading.textContent=member.display_name+' — '+(member.active?adminText('فعال',"Active"):adminText('غیرفعال',"Inactive"))+' — '+member.used.toLocaleString(adminLocale)+adminText(' جلسه'," sessions");
      const nameLabel=document.createElement('label'),name=document.createElement('input');nameLabel.textContent=adminText('نام عضو',"Member name");name.value=member.display_name;name.maxLength=100;name.required=true;nameLabel.append(name);
      const limitLabel=document.createElement('label'),limit=document.createElement('input');limitLabel.textContent=adminText('سقف جلسات (خالی یعنی بدون سقف جداگانه)',"Session limit (leave blank for no separate limit)");limit.type='number';limit.min='1';limit.max='1000';limit.value=member.session_limit??'';limitLabel.append(limit);
      const activeLabel=document.createElement('label'),active=document.createElement('select');activeLabel.textContent=adminText('وضعیت',"Status");for(const [value,title] of [['1',adminText('فعال',"Active")],['0',adminText('غیرفعال',"Inactive")]]){const option=document.createElement('option');option.value=value;option.textContent=title;option.selected=Number(value)===member.active;if(value==='0'&&member.is_buyer)option.disabled=true;active.append(option)}activeLabel.append(active);
      const reasonLabel=document.createElement('label'),reason=document.createElement('input');reasonLabel.textContent=adminText('دلیل تغییر',"Reason for change");reason.required=true;reason.maxLength=500;reasonLabel.append(reason);
      const save=document.createElement('button');save.textContent=adminText('ثبت تغییر',"Save change");form.append(nameLabel,limitLabel,activeLabel,reasonLabel,save);
      form.addEventListener('submit',async(event)=>{event.preventDefault();if(selectedWallet!==packageId){status.textContent=adminText('پکیج انتخاب‌شده تغییر کرده است؛ فهرست اعضا را دوباره باز کنید.',"The selected package changed; reopen the member list.");return}if(!window.confirm(adminText('این تغییر با دلیل در سابقه ثبت شود؟',"Record this change and its reason in the history?")))return;save.disabled=true;try{await api('/api/admin/package-wallets',{method:'POST',body:JSON.stringify({action:'edit_member',confirmed:true,package_id:packageId,member_id:member.id,revision:member.revision,name:name.value,session_limit:limit.value?Number(limit.value):null,active:Number(active.value),reason:reason.value})});if(selectedWallet===packageId){await loadMemberEditor();await loadMembers(packageId)}status.textContent=adminText('تغییر عضو ثبت شد.',"Member change saved.")}catch(error){status.textContent=adminText('تغییر ثبت نشد؛ ظرفیت، تعداد جلسات و به‌روزبودن اطلاعات را بررسی کنید.',"Could not save; check capacity, session limits and whether the data is up to date.");save.disabled=false}});
      details.append(heading,form);container.append(details);
    }
    if(!data.all_members.length)container.textContent=adminText('عضوی ثبت نشده است.',"No members have been added.");
    const history=document.createElement('details'),heading=document.createElement('summary'),list=document.createElement('ul');heading.textContent=adminText('سابقه تغییر اعضا',"Member change history");history.append(heading,list);
    for(const change of data.member_changes){const item=document.createElement('li');item.textContent=new Date(change.created_at*1000).toLocaleString(adminLocale)+' — '+change.previous_name+' ← '+change.new_name+' — '+(change.new_active?adminText('فعال',"Active"):adminText('غیرفعال',"Inactive"))+adminText(' — سقف: '," — Limit: ")+(change.new_limit??adminText('بدون سقف',"No limit"))+' — '+change.reason+adminText(' — مدیر '," — Manager ")+change.recorded_by;list.append(item)}
    if(!data.member_changes.length)list.textContent=adminText('تغییری ثبت نشده است.',"No changes recorded.");container.append(history);
  }catch(error){status.textContent=error.message}
}
`;
