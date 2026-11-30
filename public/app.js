const $ = s => document.querySelector(s);
const state = { token: localStorage.getItem("zuno_token"), user: null, communities: [], community: null, channels: [], channel: null, socket: null, mode: "login" };
const api = async (url, options={}) => {
  const res = await fetch(url,{...options,headers:{"Content-Type":"application/json",...(state.token?{Authorization:"Bearer "+state.token}:{}),...(options.headers||{})}});
  const data = await res.json().catch(()=>({}));
  if(!res.ok) throw new Error(data.error || "Что-то пошло не так");
  return data;
};
function toast(text){const el=$("#toast");el.textContent=text;el.classList.add("show");setTimeout(()=>el.classList.remove("show"),2600)}
function initials(s="Z"){return s.slice(0,1).toUpperCase()}
function showAuth(){$("#authView").classList.remove("hidden");$("#chatView").classList.add("hidden")}
function showChat(){
  $("#authView").classList.add("hidden");$("#chatView").classList.remove("hidden");
  $("#profileName").textContent=state.user.username;$("#memberName").textContent=state.user.username;
  $("#miniAvatar").textContent=initials(state.user.username);$("#profileAvatar").textContent=initials(state.user.username);
}
function setMode(mode){
  state.mode=mode;$("#authForm").classList.remove("hidden");$("#switchAuth").classList.remove("hidden");
  const reg=mode==="register";
  $("#authTitle").textContent=reg?"Создай свой аккаунт":"Рады видеть тебя";
  $("#authSubtitle").textContent=reg?"Придумай ник и пароль — и ты внутри.":"Войди, чтобы вернуться к своим людям.";
  $("#usernameField").classList.toggle("hidden",!reg);$("#loginField").classList.toggle("hidden",reg);
  $("#login").required=!reg;$("#username").required=reg;
  $("#authSubmit").innerHTML=reg?"Создать аккаунт <span>↗</span>":"Войти в ZUNO <span>↗</span>";
  $("#password").autocomplete=reg?"new-password":"current-password";
  $("#switchAuth").innerHTML=reg?'Уже есть аккаунт? <button type="button" class="text-button" id="switchButton">Войти</button>':'Впервые здесь? <button type="button" class="text-button" id="switchButton">Создать аккаунт</button>';
  $("#switchButton").onclick=()=>setMode(reg?"login":"register");
  $("#authError").textContent="";
}
$("#authForm").onsubmit=async e=>{
  e.preventDefault();$("#authError").textContent="";
  const reg=state.mode==="register";
  const username=(reg?$("#username").value:$("#login").value).trim();
  try{
    const data=await api("/api/auth/"+(reg?"register":"login"),{method:"POST",body:JSON.stringify({username,password:$("#password").value})});
    state.token=data.token;state.user=data.user;localStorage.setItem("zuno_token",state.token);await bootChat();
  }catch(err){$("#authError").textContent=err.message}
};
async function bootChat(){
  showChat();
  try{
    const d=await api("/api/communities");state.communities=d.communities;renderCommunities();
    if(state.communities.length)await selectCommunity(state.communities[0]);else showWelcome();
    if(state.socket)state.socket.disconnect();
    state.socket=io({auth:{token:state.token}});
    state.socket.on("message:new",m=>{if(state.channel&&String(m.channel_id)===String(state.channel.id))appendMessage(m)});
  }catch(e){toast(e.message)}
}
function showWelcome(){
  $("#welcome").classList.remove("hidden");$("#messageList").classList.add("hidden");$("#messageForm").classList.add("hidden");
  $("#channelTitle").textContent="начало";$("#communityName").textContent="ZUNO";$("#channelList").innerHTML="";
}
function renderCommunities(){
  $("#communityRail").innerHTML="";
  state.communities.forEach(c=>{
    const b=document.createElement("button");b.className="community-icon"+(state.community?.id===c.id?" active":"");
    b.textContent=initials(c.name);b.title=c.name;b.onclick=()=>selectCommunity(c);$("#communityRail").append(b);
  });
}
async function selectCommunity(c){
  state.community=c;state.channel=null;$("#communityName").textContent=c.name;renderCommunities();
  const d=await api("/api/communities/"+c.id+"/channels");state.channels=d.channels;$("#channelList").innerHTML="";
  state.channels.forEach(ch=>{
    const b=document.createElement("button");b.className="channel-item";b.innerHTML='<span>#</span><span></span>';
    b.lastChild.textContent=ch.name;b.onclick=()=>selectChannel(ch);$("#channelList").append(b);
  });
  if(state.channels.length)await selectChannel(state.channels[0]);else showWelcome();
}
async function selectChannel(ch){
  state.channel=ch;$("#welcome").classList.add("hidden");$("#messageList").classList.remove("hidden");$("#messageForm").classList.remove("hidden");
  $("#channelTitle").textContent=ch.name;$("#messageInput").placeholder="Написать в #"+ch.name+"...";
  [...$("#channelList").children].forEach((el,i)=>el.classList.toggle("active",state.channels[i]?.id===ch.id));
  if(state.socket)state.socket.emit("channel:join",ch.id);
  const d=await api("/api/channels/"+ch.id+"/messages");$("#messageList").innerHTML="";d.messages.forEach(appendMessage);
  $("#messageList").scrollTop=$("#messageList").scrollHeight;
}
function appendMessage(m){
  if($("#messageList").querySelector('[data-id="'+m.id+'"]'))return;
  const el=document.createElement("article");el.className="message";el.dataset.id=m.id;
  const avatar=document.createElement("div");avatar.className="user-avatar";avatar.textContent=initials(m.user?.username||m.username||"Z");
  const body=document.createElement("div");body.className="message-body";
  const meta=document.createElement("div");meta.className="message-meta";
  const name=document.createElement("b");name.textContent=m.user?.username||m.username||"Участник";
  const time=document.createElement("time");time.textContent=new Date(m.created_at||Date.now()).toLocaleString("ru-RU",{hour:"2-digit",minute:"2-digit"});
  meta.append(name,time);const p=document.createElement("p");p.textContent=m.content;body.append(meta,p);el.append(avatar,body);
  $("#messageList").append(el);$("#messageList").scrollTop=$("#messageList").scrollHeight;
}
$("#messageForm").onsubmit=async e=>{
  e.preventDefault();const content=$("#messageInput").value.trim();if(!content||!state.channel)return;$("#messageInput").value="";
  try{const d=await api("/api/channels/"+state.channel.id+"/messages",{method:"POST",body:JSON.stringify({content})});appendMessage(d.message)}
  catch(err){toast(err.message)}
};
function openModal(mode){
  const join=mode==="join";$("#modal").classList.remove("hidden");
  $("#modalEyebrow").textContent=join?"ПРИСОЕДИНИТЬСЯ":"НОВОЕ ПРОСТРАНСТВО";
  $("#modalTitle").textContent=join?"Войти по приглашению":"Создать сообщество";
  $("#modalText").textContent=join?"Введи код приглашения, который прислал друг.":"Собери друзей, команду или своё комьюнити.";
  $("#modalLabel").textContent=join?"Код приглашения":"Название сообщества";
  $("#modalInput").placeholder=join?"например, a1b2c3d4":"Например, наша компания";
  $("#modalInput").value="";$("#modalInput").maxLength=join?16:64;$("#modalError").textContent="";
  $("#modalSubmit").textContent=join?"Присоединиться":"Создать пространство";$("#modalForm").dataset.mode=mode;
  setTimeout(()=>$("#modalInput").focus(),50);
}
$("#modalClose").onclick=()=>$("#modal").classList.add("hidden");
$("#modal").onclick=e=>{if(e.target.id==="modal")$("#modal").classList.add("hidden")};
$("#modalForm").onsubmit=async e=>{
  e.preventDefault();const mode=e.currentTarget.dataset.mode;
  try{
    if(mode==="join")await api("/api/communities/join",{method:"POST",body:JSON.stringify({code:$("#modalInput").value.trim()})});
    else await api("/api/communities",{method:"POST",body:JSON.stringify({name:$("#modalInput").value.trim()})});
    $("#modal").classList.add("hidden");const d=await api("/api/communities");state.communities=d.communities;renderCommunities();
    if(state.communities.length)await selectCommunity(state.communities[state.communities.length-1]);
    toast(mode==="join"?"Ты присоединился!":"Сообщество создано");
  }catch(err){$("#modalError").textContent=err.message}
};
$("#addCommunity").onclick=()=>openModal("create");$("#joinCommunity").onclick=()=>openModal("join");
$("#welcomeCreate").onclick=()=>openModal("create");$("#welcomeJoin").onclick=()=>openModal("join");
$("#inviteButton").onclick=()=>{if(state.community){navigator.clipboard?.writeText(state.community.invite_code);toast("Код приглашения: "+state.community.invite_code)}};
$("#communityMenu").onclick=()=>{if(state.community)toast("Код приглашения: "+state.community.invite_code)};
$("#addChannel").onclick=()=>toast("Создание каналов добавим следующим этапом");
$("#logout").onclick=()=>{localStorage.removeItem("zuno_token");state.token=null;state.user=null;location.reload()};
(async()=>{
  if(state.token){try{const d=await api("/api/me");state.user=d.user;await bootChat()}catch{localStorage.removeItem("zuno_token");state.token=null;showAuth()}}
  else showAuth();
})();
