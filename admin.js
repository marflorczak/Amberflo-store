const config=window.AMBERFLO_CONFIG||{};
const state={session:null,products:[],reviews:[],editingId:null,gallery:[],mainImage:''};
const $=selector=>document.querySelector(selector);
const escapeHtml=(value='')=>String(value).replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const slug=value=>String(value).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,80);

function formatDescription(value=''){
  const lines=String(value).replace(/\r\n?/g,'\n').split('\n');
  let html='';let paragraph=[];let list=[];
  const flushParagraph=()=>{if(paragraph.length){html+=`<p>${paragraph.map(escapeHtml).join('<br>')}</p>`;paragraph=[];}};
  const flushList=()=>{if(list.length){html+=`<ul>${list.map(item=>`<li>${escapeHtml(item)}</li>`).join('')}</ul>`;list=[];}};
  lines.forEach(rawLine=>{
    const line=rawLine.trim();
    if(!line){flushParagraph();flushList();return;}
    const bullet=line.match(/^[-•]\s+(.+)$/);
    if(bullet){flushParagraph();list.push(bullet[1]);return;}
    flushList();paragraph.push(line);
  });
  flushParagraph();flushList();
  return html||'<p class="description-empty">Podgląd pojawi się tutaj.</p>';
}

function updateDescriptionPreviews(){
  const form=$('#productForm');
  ['description_pl','description_en'].forEach(name=>{
    const preview=document.querySelector(`[data-description-preview="${name}"]`);
    if(preview)preview.innerHTML=formatDescription(form.elements.namedItem(name)?.value||'');
  });
}

function setupDescriptionEditors(){
  const form=$('#productForm');
  ['description_pl','description_en'].forEach(name=>{
    const textarea=form.elements.namedItem(name);const label=textarea?.closest('label');
    if(!textarea||!label)return;
    textarea.rows=8;label.classList.add('description-field');
    const help=document.createElement('small');help.className='description-help';help.textContent='Nowy akapit: naciśnij Enter dwa razy. Lista punktowana: rozpocznij każdą linię od „- ”. Nie wpisuj kodu HTML.';
    const previewLabel=document.createElement('span');previewLabel.className='description-preview-label';previewLabel.textContent='Podgląd opisu w sklepie';
    const preview=document.createElement('div');preview.className='description-preview';preview.dataset.descriptionPreview=name;
    label.append(help,previewLabel,preview);
  });
  form.addEventListener('input',event=>{if(event.target.matches('[name="description_pl"], [name="description_en"]'))updateDescriptionPreviews()});
  updateDescriptionPreviews();
}

function setupFulfilmentEditors(){
  const form=$('#productForm');const anchor=form.elements.namedItem('price')?.closest('label');
  if(!anchor)return;
  const fields=[
    {name:'availability_pl',label:'Dostępność po polsku',placeholder:'np. Dostępny'},
    {name:'availability_en',label:'Dostępność po angielsku',placeholder:'np. Available'},
    {name:'shipping_time_pl',label:'Czas realizacji po polsku',placeholder:'np. Wysyłka w 1–3 dni robocze'},
    {name:'shipping_time_en',label:'Czas realizacji po angielsku',placeholder:'np. Ships within 1–3 business days'}
  ];
  fields.forEach(field=>{
    const label=document.createElement('label');label.className='fulfilment-field';
    const input=document.createElement('input');input.name=field.name;input.placeholder=field.placeholder;input.required=true;
    label.append(document.createTextNode(field.label),input);anchor.before(label);
  });
}

function authHeaders(json=true){
  if(!state.session?.access_token)throw new Error('Zaloguj się ponownie.');
  const headers={apikey:config.supabaseAnonKey,Authorization:'Bearer '+state.session.access_token};
  if(json)headers['Content-Type']='application/json';
  return headers;
}
async function fetchWithTimeout(url,options={},timeout=15000){
  const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),timeout);
  try{return await fetch(url,{...options,signal:controller.signal})}
  catch(error){if(error.name==='AbortError')throw new Error('Serwer nie odpowiedział w ciągu 15 sekund. Odśwież stronę i spróbuj ponownie.');throw error}
  finally{clearTimeout(timer)}
}
async function api(path,options={}){
  const token=state.session?.access_token;
  const headers={...authHeaders(options.json!==false),...options.headers};
  const write=options.method && !path.includes('/rpc/') && options.method!=='GET';
  if(write)headers.Prefer='return=representation';
  const response=await fetchWithTimeout(config.supabaseUrl+path,{...options,headers});
  const body=await response.text();
  if(!token||state.session?.access_token!==token)throw new Error('Sesja zakończona.');
  if(!response.ok){
    let message='Błąd '+response.status;
    try{message=JSON.parse(body).message||message}catch{}
    if(response.status===401)logout('Sesja wygasła. Zaloguj się ponownie.');
    throw new Error(message);
  }
  const data=body?JSON.parse(body):null;
  if(write && !data?.length){
    logout('Zmiana nie została zapisana. Sprawdź uprawnienia i zaloguj się ponownie.');
    throw new Error('Nie zapisano zmiany.');
  }
  if(write)refreshSidebarCounts();
  return data;
}
function toast(message){const el=$('#adminToast');el.textContent=message;el.classList.add('show');clearTimeout(window.adminToastTimer);window.adminToastTimer=setTimeout(()=>el.classList.remove('show'),2500)}
function setLoginStatus(message){$('#loginStatus').textContent=message||''}

async function showDashboard(){
  setLoginStatus('');$('#loginView').hidden=true;$('#adminView').hidden=false;$('#adminEmail').textContent=state.session.user.email;
  refreshSidebarCounts();
  await loadProducts();
}

// Zapytania HEAD pobierają wyłącznie liczbę rekordów. Nie odświeżają sesji MFA.
const sidebarCounts = [
  ['productCount','products','Wszystkie produkty'],
  ['reviewCount','reviews','Wszystkie opinie'],
  ['shippingCount','shipping_methods','Metody dostawy'],
  ['orderCount','orders','Wszystkie zamówienia'],
  ['pendingReviews','reviews','Opinie do zatwierdzenia','status=eq.pending'],
  ['newOrders','orders','Opłacone lub oczekujące na przelew tradycyjny','status=in.(paid,awaiting_transfer)']
];

function installSidebarCounts(){
  for(const [totalId,newId] of [['reviewCount','pendingReviews'],['orderCount','newOrders']]){
    const total=document.getElementById(totalId);
    const group=document.createElement('span');
    group.className='sidebar-counts';
    const badge=document.createElement('b');
    badge.id=newId;
    badge.className='sidebar-new';
    badge.hidden=true;
    badge.setAttribute('aria-live','polite');
    total.replaceWith(group);
    group.append(total,badge);
  }
  setInterval(refreshSidebarCounts,30000);
  document.addEventListener('visibilitychange',refreshSidebarCounts);
  window.addEventListener('online',refreshSidebarCounts);
}
document.addEventListener('DOMContentLoaded',installSidebarCounts,{once:true});

let countRequest=0;
function refreshSidebarCounts(){
  const session=state.session;
  if(!session || document.hidden)return;
  const request=++countRequest;
  for(const [id,table,label,filter] of sidebarCounts){
    const url=config.supabaseUrl+'/rest/v1/'+table+'?select=id'+(filter?'&'+filter:'');
    const badge=document.getElementById(id);
    fetchWithTimeout(url,{method:'HEAD',cache:'no-store',headers:{...authHeaders(false),Prefer:'count=exact'}})
      .then(response=>{
        if(request!==countRequest || session!==state.session)return;
        const total=response.headers.get('content-range')?.split('/')[1];
        if(!response.ok || !/^\d+$/.test(total))throw new Error('Brak liczby rekordów');
        badge.hidden=!!filter && total==='0';
        badge.classList.remove('count-stale');
        if(badge.textContent!==total)badge.textContent=total;
        badge.title=label+' · '+total;
        badge.setAttribute('aria-label',badge.title);
      })
      .catch(()=>{
        if(request!==countRequest || session!==state.session)return;
        if(badge.textContent==='…' || !badge.textContent)badge.textContent='—';
        badge.classList.add('count-stale');
        badge.title=label+' · Nie udało się odświeżyć licznika';
        badge.setAttribute('aria-label',badge.title);
      });
  }
}

async function loadProducts(){state.products=await api('/rest/v1/products?select=*&order=sort_order.asc');renderProducts()}
function renderProducts(){
  $('#adminProducts').innerHTML=state.products.length?state.products.map(product=>`<article class="admin-product"><img src="${escapeHtml(product.main_image||product.gallery?.[0]||'LOGO.png')}" alt=""><div><h3>${escapeHtml(product.name_pl)} <span class="visibility ${product.active?'':'hidden'}">${product.active?'Widoczny':'Ukryty'}</span></h3><p>${escapeHtml(product.category)} · ${escapeHtml(product.height||'—')} · ${escapeHtml(product.pieces||'—')} bryłek</p><p class="admin-fulfilment">${escapeHtml(product.availability_pl||'Dostępny')} · ${escapeHtml(product.shipping_time_pl||'Wysyłka w 1–3 dni robocze')}</p><p class="admin-fulfilment">${product.show_price===false?'Cena ukryta':'Cena widoczna'} · ${product.purchasable===false?'Koszyk wyłączony':'Można kupić'} · ${product.show_fulfilment===false?'Dostępność ukryta':'Dostępność widoczna'}</p><strong>${Number(product.price).toLocaleString('pl-PL')} zł</strong></div><div class="product-actions"><button data-edit-product="${escapeHtml(product.id)}">Edytuj</button><button data-toggle-product="${escapeHtml(product.id)}">${product.active?'Ukryj':'Pokaż'}</button><button class="danger" data-delete-product="${escapeHtml(product.id)}">Usuń</button></div></article>`).join(''):'<div class="empty-admin">Nie ma jeszcze produktów. Dodaj pierwszy produkt.</div>';
}

async function loadReviews(){
  try{
    state.reviews=await api('/rest/v1/reviews?select=*&order=created_at.desc');
    renderReviews();
  }catch{
    $('#adminReviews').textContent='Nie udało się wczytać opinii. Kliknij ponownie zakładkę Opinie.';
  }
}

function reviewImages(review){
  const prefix=config.supabaseUrl+'/storage/v1/object/public/review-images/';
  return Array.isArray(review.images)?review.images.filter(url=>typeof url==='string'&&url.startsWith(prefix)):[];
}

function reviewImageGrid(images){
  if(!images.length)return '';
  return `<div class="review-admin-photos">${images.map((src,index)=>`<a href="${escapeHtml(src)}" target="_blank" rel="noreferrer" title="Otwórz zdjęcie ${index+1}"><img src="${escapeHtml(src)}" alt="Zdjęcie opinii ${index+1}" loading="lazy"></a>`).join('')}</div>`;
}

function reviewStoragePath(url){
  const marker='/storage/v1/object/public/review-images/';
  const index=String(url||'').indexOf(marker);
  if(index<0)return '';
  return decodeURIComponent(String(url).slice(index+marker.length));
}

async function deleteReviewImages(review){
  const paths=reviewImages(review).map(reviewStoragePath).filter(Boolean);
  await Promise.all(paths.map(path=>{
    const encoded=path.split('/').map(encodeURIComponent).join('/');
    return fetch(`${config.supabaseUrl}/storage/v1/object/review-images/${encoded}`,{method:'DELETE',headers:authHeaders(false)}).catch(()=>null);
  }));
}

function renderReviews(){
  $('#adminReviews').innerHTML=state.reviews.length?state.reviews.map(review=>`<article class="review-admin-card"><header><div><b>${escapeHtml(review.name)}</b> · ${'★'.repeat(Number(review.rating)||0)}</div><small>${new Date(review.created_at).toLocaleDateString('pl-PL')} · ${escapeHtml(review.status)}</small></header><p>${escapeHtml(review.content)}</p>${reviewImageGrid(reviewImages(review))}<footer>${review.status!=='approved'?`<button class="approve" data-review-status="approved" data-review-id="${review.id}">Zatwierdź</button>`:''}${review.status!=='rejected'?`<button class="reject" data-review-status="rejected" data-review-id="${review.id}">Odrzuć</button>`:''}<button data-delete-review="${review.id}">Usuń</button></footer></article>`).join(''):'<div class="empty-admin">Nie ma jeszcze opinii.</div>';
}

function fillForm(product){
  const form=$('#productForm');form.reset();
  const values=product||{id:'',sort_order:(state.products.at(-1)?.sort_order||0)+10,name_pl:'',name_en:'',description_pl:'',description_en:'',availability_pl:'Dostępny',availability_en:'Available',shipping_time_pl:'Wysyłka w 1–3 dni robocze',shipping_time_en:'Ships within 1–3 business days',price:'',category:'classic',height:'',width:'',pieces:'',badge_pl:'',badge_en:'',active:true,show_price:true,purchasable:true,show_fulfilment:true};
  Object.entries(values).forEach(([key,value])=>{const field=form.elements.namedItem(key);if(!field)return;if(field.type==='checkbox')field.checked=Boolean(value);else if(!Array.isArray(value)&&value!==null)field.value=value});
  state.editingId=product?.id||null;state.gallery=[...(product?.gallery||[])];state.mainImage=product?.main_image||state.gallery[0]||'';
  form.elements.id.readOnly=Boolean(product);$('#editorTitle').textContent=product?'Edytuj produkt':'Nowy produkt';$('#editorStatus').textContent='';$('#imageFiles').value='';renderGalleryEditor();updateDescriptionPreviews();$('#productEditor').showModal();
}
function renderGalleryEditor(){
  $('#galleryEditor').innerHTML=state.gallery.length?state.gallery.map((src,index)=>`<div class="gallery-edit-item ${src===state.mainImage?'main':''}"><img src="${escapeHtml(src)}" alt="Zdjęcie ${index+1}"><button type="button" class="remove-image" data-remove-image="${index}" aria-label="Usuń zdjęcie">×</button><button type="button" data-main-image="${index}">${src===state.mainImage?'Zdjęcie główne':'Ustaw jako główne'}</button></div>`).join(''):'<div class="empty-admin">Dodaj co najmniej jedno zdjęcie produktu.</div>';
}
async function uploadFile(file,productId){
  if(file.size>10*1024*1024)throw new Error(`Plik ${file.name} jest większy niż 10 MB.`);
  const path=`${slug(productId)}/${Date.now()}-${Math.random().toString(36).slice(2,7)}-${slug(file.name.replace(/\.[^.]+$/,''))}.${(file.name.split('.').pop()||'webp').toLowerCase()}`;
  const encoded=path.split('/').map(encodeURIComponent).join('/');
  const response=await fetch(`${config.supabaseUrl}/storage/v1/object/product-images/${encoded}`,{method:'POST',headers:{...authHeaders(false),'Content-Type':file.type||'application/octet-stream','x-upsert':'false'},body:file});
  if(!response.ok){const body=await response.json().catch(()=>({}));throw new Error(body.message||`Nie udało się wysłać ${file.name}`)}
  return `${config.supabaseUrl}/storage/v1/object/public/product-images/${encoded}`;
}
async function saveProduct(form){
  const status=$('#editorStatus');const button=$('#saveProduct');status.textContent='Zapisywanie…';button.disabled=true;
  try{
    const data=Object.fromEntries(new FormData(form));const id=state.editingId||slug(data.id||data.name_pl);if(!id)throw new Error('Podaj nazwę lub ID produktu.');
    const files=[...$('#imageFiles').files];for(const file of files){const url=await uploadFile(file,id);state.gallery.push(url);if(!state.mainImage)state.mainImage=url}
    if(!state.gallery.length&&state.mainImage)state.gallery=[state.mainImage];if(!state.gallery.length)throw new Error('Dodaj co najmniej jedno zdjęcie.');
    if(!state.gallery.includes(state.mainImage))state.mainImage=state.gallery[0];
    const payload={id,name_pl:data.name_pl.trim(),name_en:data.name_en.trim(),description_pl:data.description_pl.trim(),description_en:data.description_en.trim(),availability_pl:data.availability_pl.trim()||'Dostępny',availability_en:data.availability_en.trim()||'Available',shipping_time_pl:data.shipping_time_pl.trim()||'Wysyłka w 1–3 dni robocze',shipping_time_en:data.shipping_time_en.trim()||'Ships within 1–3 business days',price:Math.round(Number(data.price)),category:data.category,height:data.height.trim(),width:data.width.trim(),pieces:data.pieces.trim(),badge_pl:data.badge_pl.trim(),badge_en:data.badge_en.trim(),main_image:state.mainImage,gallery:state.gallery,active:form.elements.active.checked,show_price:form.elements.show_price.checked,purchasable:form.elements.purchasable.checked,show_fulfilment:form.elements.show_fulfilment.checked,sort_order:Number(data.sort_order)||0,updated_at:new Date().toISOString()};
    if(state.editingId)await api(`/rest/v1/products?id=eq.${encodeURIComponent(state.editingId)}`,{method:'PATCH',headers:{Prefer:'return=minimal'},body:JSON.stringify(payload)});else await api('/rest/v1/products',{method:'POST',headers:{Prefer:'return=minimal'},body:JSON.stringify(payload)});
    $('#productEditor').close();await loadProducts();toast('Produkt zapisany.');
  }catch(error){status.textContent=error.message}finally{button.disabled=false}
}

document.addEventListener('click',async event=>{
  const tab=event.target.closest('[data-tab]');if(tab){document.querySelectorAll('.admin-tab').forEach(button=>button.classList.toggle('active',button===tab));document.querySelectorAll('.panel').forEach(panel=>panel.classList.toggle('active',panel.id===`${tab.dataset.tab}Panel`))}
  const edit=event.target.closest('[data-edit-product]');if(edit)fillForm(state.products.find(product=>product.id===edit.dataset.editProduct));
  const toggle=event.target.closest('[data-toggle-product]');if(toggle){const product=state.products.find(item=>item.id===toggle.dataset.toggleProduct);await api(`/rest/v1/products?id=eq.${encodeURIComponent(product.id)}`,{method:'PATCH',headers:{Prefer:'return=minimal'},body:JSON.stringify({active:!product.active,updated_at:new Date().toISOString()})});await loadProducts();toast(product.active?'Produkt ukryty.':'Produkt opublikowany.')}
  const remove=event.target.closest('[data-remove-image]');if(remove){const index=Number(remove.dataset.removeImage);const removed=state.gallery[index];state.gallery.splice(index,1);if(removed===state.mainImage)state.mainImage=state.gallery[0]||'';renderGalleryEditor()}
  const main=event.target.closest('[data-main-image]');if(main){state.mainImage=state.gallery[Number(main.dataset.mainImage)];renderGalleryEditor()}
  const del=event.target.closest('[data-delete-product]');if(del&&confirm('Usunąć ten produkt na stałe?')){await api(`/rest/v1/products?id=eq.${encodeURIComponent(del.dataset.deleteProduct)}`,{method:'DELETE'});await loadProducts();toast('Produkt usunięty.')}
  const reviewStatus=event.target.closest('[data-review-status]');if(reviewStatus){await api(`/rest/v1/reviews?id=eq.${reviewStatus.dataset.reviewId}`,{method:'PATCH',headers:{Prefer:'return=minimal'},body:JSON.stringify({status:reviewStatus.dataset.reviewStatus})});await loadReviews();toast('Status opinii zmieniony.')}
  const deleteReview=event.target.closest('[data-delete-review]');if(deleteReview&&confirm('Usunąć opinię na stałe?')){const review=state.reviews.find(item=>String(item.id)===String(deleteReview.dataset.deleteReview));if(review)await deleteReviewImages(review);await api(`/rest/v1/reviews?id=eq.${deleteReview.dataset.deleteReview}`,{method:'DELETE'});await loadReviews();toast('Opinia usunięta.')}
});

$('#addProduct').onclick=()=>fillForm();document.querySelectorAll('.close-editor').forEach(button=>button.onclick=()=>$('#productEditor').close());$('#productForm').addEventListener('submit',event=>{event.preventDefault();saveProduct(event.target)});
setupFulfilmentEditors();
setupDescriptionEditors();

$('#loginForm').querySelector('button').disabled=true; // Odblokuje się po uruchomieniu modułu MFA.
