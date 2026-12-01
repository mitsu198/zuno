class ZunoSocket {
  constructor(token) {
    this.token=token; this.handlers=new Map(); this.connected=false; this.closed=false; this.ws=null; this.retry=0;
    this.connect();
  }
  on(event,fn){if(!this.handlers.has(event))this.handlers.set(event,[]);this.handlers.get(event).push(fn);if(event==="connect"&&this.connected){try{fn({reconnected:this.retry>0})}catch(err){console.error("ZUNO realtime handler",err)}}return this}
  emit(event,data={}){if(this.ws?.readyState===WebSocket.OPEN)this.ws.send(JSON.stringify({event,data}));return this}
  dispatch(event,data){for(const fn of this.handlers.get(event)||[]){try{fn(data)}catch(err){console.error("ZUNO realtime handler",err)}}}
  connect(){
    if(this.closed)return;
    const scheme=location.protocol==="https:"?"wss:":"ws:";
    this.ws=new WebSocket(scheme+"//"+location.host+"/realtime/global?token="+encodeURIComponent(this.token));
    this.ws.onopen=()=>{this.connected=true;this.retry=0;};
    this.ws.onmessage=e=>{let packet;try{packet=JSON.parse(e.data)}catch{return}if(packet.event==="connect")this.dispatch("connect",packet.data);else this.dispatch(packet.event,packet.data)};
    this.ws.onerror=()=>{if(!this.connected)this.dispatch("connect_error",new Error("Realtime connection failed"))};
    this.ws.onclose=()=>{const wasConnected=this.connected;this.connected=false;if(wasConnected)this.dispatch("disconnect","transport close");if(!this.closed){this.retry++;setTimeout(()=>this.connect(),Math.min(1000*this.retry,10000))}};
  }
  disconnect(){this.closed=true;this.connected=false;this.ws?.close();}
}

const $ = s => document.querySelector(s);
const state = { token: localStorage.getItem("zuno_token"), user: null, communities: [], community: null, channels: [], channel: null, dmUser: null, friendsMode: false, socket: null, call: null, mode: "login", voiceRoom: null, voiceStream: null, voicePeers: new Map(), voiceScreenStream: null, voiceScreenSenders: new Map(), voiceMembers: [], voiceVolumes: new Map(), voiceAudioContext: null, voiceMeters: new Map(), voiceMeterFrame: null, preferences: {}, replyTo: null, typingTimeout: null, typingActive: false, typingHideTimeout: null };
const api = async (url, options={}) => {
  const res = await fetch(url,{...options,headers:{"Content-Type":"application/json",...(state.token?{Authorization:"Bearer "+state.token}:{}),...(options.headers||{})}});
  const data = await res.json().catch(()=>({}));
  if(!res.ok) throw new Error(data.error || "Что-то пошло не так");
  return data;
};
function toast(text){const el=$("#toast");el.textContent=text;el.classList.add("show");setTimeout(()=>el.classList.remove("show"),2600)}
function initials(s="Z"){return s.slice(0,1).toUpperCase()}
function closeMobileSidebar(){document.body.classList.remove("mobile-sidebar-open");$("#mobileSidebarBackdrop")?.classList.add("hidden")}
function applyAvatar(el,url){
  if(!el)return;
  if(url){el.textContent="";el.style.backgroundImage="url('"+url+"')";el.classList.add("has-image")}
  else{el.style.backgroundImage="";el.textContent=initials(state.user?.username||"Z");el.classList.remove("has-image")}
}
function readFileAsDataURL(file){return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=reject;reader.readAsDataURL(file)})}
async function imageAsDataURL(file){
  if(file.type==="image/gif"){if(file.size>300000)throw new Error("GIF должен быть меньше 300 КБ");return readFileAsDataURL(file)}
  if(!file.type.startsWith("image/"))throw new Error("Выбери изображение");
  const bitmap=await createImageBitmap(file);let scale=Math.min(1,1400/Math.max(bitmap.width,bitmap.height));
  const canvas=document.createElement("canvas"),ctx=canvas.getContext("2d");
  for(let attempt=0;attempt<7;attempt++){
    canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale));
    ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,"image/webp",Math.max(.42,.82-attempt*.07)));
    if(blob&&blob.size<=300000){bitmap.close();return readFileAsDataURL(blob)}
    scale*=.82;
  }
  bitmap.close();throw new Error("Не удалось сжать изображение до 300 КБ");
}
function pickImage(kind){state.uploadKind=kind;$("#imageUploadInput").value="";$("#imageUploadInput").click()}
$("#imageUploadInput").onchange=async()=>{
  const file=$("#imageUploadInput").files?.[0];if(!file)return;
  const kind=state.uploadKind||"message";
  try{
    toast("Подготавливаем изображение…");
    const data_url=await imageAsDataURL(file);
    const uploaded=await api("/api/media",{method:"POST",body:JSON.stringify({kind,data_url})});
    if(kind==="avatar"||kind==="banner"){
      state.user={...state.user,...uploaded.user};
      applyAvatar($("#miniAvatar"),state.user.avatar);applyAvatar($("#profileAvatar"),state.user.avatar);
      paintProfileAvatar($("#profileCardAvatar"),state.user.avatar,state.user.username);
      if(state.user.banner){$("#memberPanel").style.backgroundImage="linear-gradient(180deg,rgba(20,20,28,.25),#232428 190px),url('"+state.user.banner+"')";$("#profileCardBanner").style.backgroundImage="linear-gradient(180deg,#14141a22,#14141a88),url('"+state.user.banner+"')"}
      toast(kind==="avatar"?"Аватар обновлён":"Обложка профиля обновлена");
    }else{
      const target=state.dmUser?"/api/dms/"+state.dmUser.id:"/api/channels/"+state.channel?.id+"/messages";
      if(!state.dmUser&&!state.channel)throw new Error("Сначала открой чат");
      const sent=await api(target,{method:"POST",body:JSON.stringify({content:"",media_id:uploaded.media_id})});
      appendMessage({...sent.message,user:{username:state.user.username,avatar:state.user.avatar}});
      toast("Изображение отправлено");
    }
  }catch(e){toast(e.message||"Не удалось загрузить изображение")}
};
function showImageLightbox(src){
  const overlay=$("#imageLightbox"),img=$("#lightboxImage");img.src=src;overlay.classList.remove("hidden");
}
$("#imageLightbox").onclick=()=>$("#imageLightbox").classList.add("hidden");$("#lightboxImage").onclick=e=>e.stopPropagation();
function showAuth(){$("#authView").classList.remove("hidden");$("#chatView").classList.add("hidden")}
function showChat(){
  $("#authView").classList.add("hidden");$("#chatView").classList.remove("hidden");
  $("#profileName").textContent=state.user.username;$("#memberName").textContent=state.user.username;
  $("#miniAvatar").textContent=initials(state.user.username);$("#profileAvatar").textContent=initials(state.user.username);
  applyAvatar($("#miniAvatar"),state.user.avatar);applyAvatar($("#profileAvatar"),state.user.avatar);
  if(state.user.banner)$("#memberPanel").style.backgroundImage="linear-gradient(180deg,rgba(20,20,28,.25),#232428 190px),url('"+state.user.banner+"')";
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
setMode("login");
async function bootChat(){
  try{const me=await api("/api/me");state.user=me.user;state.preferences=me.preferences||{};applyTheme(state.preferences.theme||localStorage.getItem("zuno_theme")||"dark")}catch(e){console.warn("Profile settings unavailable",e.message)}
  showChat();
  try{
    const d=await api("/api/communities");state.communities=d.communities;renderCommunities();
    if(state.communities.length)await selectCommunity(state.communities[0]);else showWelcome();
    if(state.socket)state.socket.disconnect();
    state.socket=new ZunoSocket(state.token);
    state.socket.on("message:new",m=>{if(!state.dmUser&&state.channel&&String(m.channel_id)===String(state.channel.id))appendMessage(m)});
    state.socket.on("dm:typing",d=>{
      if(state.dmUser&&String(d.user_id)===String(state.dmUser.id)){
        const el=$("#typingIndicator");el.textContent=d.active?(d.username+" печатает…"):"";el.classList.toggle("visible",!!d.active);
      }
    });
    state.socket.on("typing:update",d=>{
      if(!state.dmUser&&state.channel&&String(d.channel_id)===String(state.channel.id)&&String(d.user_id)!==String(state.user.id)){
        const el=$("#typingIndicator");el.textContent=d.active?(d.username+" печатает…"):"";el.classList.toggle("visible",!!d.active);
      }
    });
    state.socket.on("connect_error",()=>toast("Соединение потеряно. Переподключаемся…"));
    state.socket.on("connect",()=>{if(state.channel)state.socket.emit("channel:join",state.channel.id)});
    state.socket.on("message:updated",m=>{
      if(!state.dmUser&&state.channel&&String(m.channel_id)===String(state.channel.id)){
        const el=$('#messageList').querySelector('[data-id="'+m.id+'"]');
        if(el){const p=el.querySelector('.message-body p');if(p)p.textContent=m.content;let edited=el.querySelector('.message-edited');if(!edited){edited=document.createElement('small');edited.className='message-edited';el.querySelector('.message-meta').append(edited)}edited.textContent='изменено'}
      }
    });
    state.socket.on("message:deleted",m=>{
      if(!state.dmUser&&state.channel&&String(m.channel_id)===String(state.channel.id))$('#messageList').querySelector('[data-id="'+m.id+'"]')?.remove();
    });
    state.socket.on("message:reactions",m=>{
      if(!state.dmUser&&state.channel&&String(m.channel_id)===String(state.channel.id)){
        const el=$('#messageList').querySelector('[data-id="'+m.id+'"]');if(el)renderMessageReactions(el,m.reactions||[]);
      }
    });
    state.socket.on("dm:new",m=>{
      if(state.dmUser&&String(m.sender_id)===String(state.dmUser.id)){appendMessage(m);api("/api/dms/"+m.sender_id+"/read",{method:"POST"}).catch(()=>{})}
      else{const id=String(m.sender_id);dmUnreadByUser[id]=Number(dmUnreadByUser[id]||0)+1;if(state.friendsMode)showFriends()}
    });
    state.socket.on("dm:read",d=>{if(state.dmUser&&String(state.dmUser.id)===String(d.readerId)){$("#messageList").querySelectorAll(".dm-read-status").forEach(n=>{n.textContent="Прочитано";n.classList.add("is-read")})}});
    state.socket.on("friend:request",m=>{toast(m.username+" отправил заявку в друзья");if(state.friendsMode)showFriends()});
    state.socket.on("friend:accepted",m=>{toast(m.username+" теперь у тебя в друзьях");if(state.friendsMode)showFriends()});
    state.socket.on("notification:new",n=>{notificationItems.unshift(n);notificationItems=notificationItems.slice(0,40);renderNotifications();playNotificationTone(n.kind==="friend_request"||n.kind==="friend_accepted"?"friend":"message");showDesktopNotification(n);toast("Новое уведомление")});
    state.socket.on("call:incoming",data=>{playNotificationTone("call");onIncomingCall(data)});
    state.socket.on("call:ringing",({callId})=>{if(state.call)state.call.callId=callId});
    state.socket.on("call:accepted",onCallAccepted);
    state.socket.on("call:signal",onCallSignal);
    state.socket.on("call:rejected",()=>finishCall("Друг отклонил вызов",false));
    state.socket.on("call:ended",()=>finishCall("Звонок завершён",false));
    state.socket.on("call:error",d=>{toast(d.message||"Ошибка звонка");if(state.call&&!state.call.callId)finishCall("",false)});
    await loadNotifications();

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
    b.textContent=initials(c.name);b.title=c.name;b.setAttribute("aria-label","Открыть сообщество: "+c.name);b.setAttribute("data-tooltip",c.name);b.onclick=()=>selectCommunity(c);$("#communityRail").append(b);
  });
}
async function selectCommunity(c){
  closeMobileSidebar();state.community=c;state.channel=null;$("#communityName").textContent=c.name;renderCommunities();
  const d=await api("/api/communities/"+c.id+"/channels");state.channels=d.channels;await loadVoiceRooms();$("#channelList").innerHTML="";
  state.channels.forEach(ch=>{
    const b=document.createElement("button");b.className="channel-item";b.innerHTML='<span>#</span><span></span>';
    b.lastChild.textContent=ch.name;b.onclick=()=>selectChannel(ch);$("#channelList").append(b);
  });
  if(state.channels.length)await selectChannel(state.channels[0]);else showWelcome();
}
async function selectChannel(ch){
  $("#dmBackButton").classList.add("hidden");
  $("#startAudioCall").classList.add("hidden");$("#startVideoCall").classList.add("hidden");
  if(state.typingActive){state.typingActive=false;clearTimeout(state.typingTimeout);state.socket?.emit(state.dmUser?"dm:typing:stop":"typing:stop",state.dmUser?{toUserId:state.dmUser.id}:{channelId:state.channel?.id})}closeMobileSidebar();state.dmUser=null;state.friendsMode=false;state.channel=ch;state.replyTo=null;$("#typingIndicator").textContent="";$("#typingIndicator").classList.remove("visible");$("#friendsView").classList.add("hidden");$("#welcome").classList.add("hidden");$("#messageList").classList.remove("hidden");$("#messageForm").classList.remove("hidden");
  $("#channelTitle").textContent=ch.name;$("#messageInput").placeholder="Написать в #"+ch.name+"...";
  [...$("#channelList").children].forEach((el,i)=>el.classList.toggle("active",state.channels[i]?.id===ch.id));
  if(state.socket)state.socket.emit("channel:join",ch.id);
  const d=await api("/api/channels/"+ch.id+"/messages");$("#messageList").innerHTML="";d.messages.forEach(appendMessage);
  $("#messageList").scrollTop=$("#messageList").scrollHeight;
}
function renderMessageReactions(el,reactions=[]){
  let row=el.querySelector(".message-reactions");
  if(!row){row=document.createElement("div");row.className="message-reactions";el.querySelector(".message-body").append(row)}
  row.innerHTML="";
  reactions.forEach(r=>{
    const b=document.createElement("button");b.type="button";b.className="reaction-chip"+(r.reacted?" reacted":"");
    b.textContent=r.emoji+" "+r.count;b.title="Поставить или убрать реакцию";
    b.onclick=()=>toggleReaction(el.dataset.id,r.emoji);row.append(b);
  });
}
async function toggleReaction(messageId,emoji){
  if(!state.channel||state.dmUser)return;
  try{
    const d=await api("/api/channels/"+state.channel.id+"/messages/"+messageId+"/reactions",{method:"POST",body:JSON.stringify({emoji})});
    const el=$("#messageList").querySelector('[data-id="'+messageId+'"]');if(el)renderMessageReactions(el,d.reactions);
  }catch(e){toast(e.message)}
}
async function editMessage(messageId,current){
  const content=prompt("Измени сообщение:",current);
  if(content===null||content.trim()===current)return;
  try{await api("/api/channels/"+state.channel.id+"/messages/"+messageId,{method:"PATCH",body:JSON.stringify({content})})}
  catch(e){toast(e.message)}
}
async function deleteMessage(messageId){
  if(!confirm("Удалить это сообщение?"))return;
  try{await api("/api/channels/"+state.channel.id+"/messages/"+messageId,{method:"DELETE"})}
  catch(e){toast(e.message)}
}
function appendMessage(m){
  if($("#messageList").querySelector('[data-id="'+m.id+'"]'))return;
  const el=document.createElement("article");el.className="message";el.dataset.id=m.id;
  const avatar=document.createElement("div");avatar.className="user-avatar";avatar.textContent=initials(m.user?.username||m.username||"Z");if(m.user?.avatar)applyAvatar(avatar,m.user.avatar);avatar.title="Открыть профиль";avatar.style.cursor="pointer";avatar.onclick=()=>openProfile(m.user?.id||m.user_id||m.sender_id);
  const body=document.createElement("div");body.className="message-body";
  const meta=document.createElement("div");meta.className="message-meta";
  const name=document.createElement("b");name.textContent=m.user?.username||m.username||"Участник";name.title="Открыть профиль";name.onclick=()=>openProfile(m.user?.id||m.user_id||m.sender_id);
  const time=document.createElement("time");time.textContent=new Date(m.created_at||Date.now()).toLocaleString("ru-RU",{hour:"2-digit",minute:"2-digit"});
  meta.append(name,time);
  if(m.edited_at){const edited=document.createElement("small");edited.className="message-edited";edited.textContent="изменено";meta.append(edited)}
  if(m.reply_to&&m.reply_content){const quote=document.createElement("div");quote.className="message-reply-preview";quote.textContent="↪ "+(m.reply_username||"Ответ")+" · "+m.reply_content;body.append(quote)}
  if(m.content){const p=document.createElement("p");p.textContent=m.content;body.append(meta,p)}else body.append(meta);
  if(m.media_url){const image=document.createElement("img");image.className="message-image";image.src=m.media_url;image.alt="Изображение";image.loading="lazy";image.onclick=()=>showImageLightbox(m.media_url);body.append(image)}
  el.append(avatar,body);
  const own=String(m.user_id??m.sender_id)===String(state.user?.id);
  if(state.dmUser&&own){const receipt=document.createElement("small");receipt.className="dm-read-status";receipt.textContent=m.read_at?"Прочитано":"Отправлено";if(m.read_at)receipt.classList.add("is-read");body.append(receipt)}
  if(!state.dmUser){
    const actions=document.createElement("div");actions.className="message-actions";
    const reply=document.createElement("button");reply.type="button";reply.textContent="↩";reply.title="Ответить";reply.onclick=()=>{state.replyTo={id:m.id,username:m.user?.username||m.username||"Участник",content:m.content};$("#messageInput").placeholder="Ответ "+state.replyTo.username+"…";$("#messageInput").focus()};actions.append(reply);
    const react=document.createElement("button");react.type="button";react.textContent="☺";react.title="Добавить реакцию";react.onclick=()=>toggleReaction(m.id,"👍");actions.append(react);
    if(own||["owner","admin","moderator"].includes(state.community?.role)){
      const edit=document.createElement("button");edit.type="button";edit.textContent="✎";edit.title="Изменить сообщение";edit.onclick=()=>editMessage(m.id,m.content);actions.append(edit);
      const del=document.createElement("button");del.type="button";del.textContent="⌫";del.title="Удалить сообщение";del.onclick=()=>deleteMessage(m.id);actions.append(del);
    }
    el.append(actions);
    el.addEventListener("contextmenu",e=>{
      e.preventDefault();
      const choices=["👍 Реакция"];if(own||["owner","admin","moderator"].includes(state.community?.role))choices.push("Изменить","Удалить");
      const action=prompt("Действие с сообщением:\n"+choices.map((x,i)=>(i+1)+". "+x).join("\n"));
      if(action==="1")toggleReaction(m.id,"👍");
      if(action==="2"&&choices.includes("Изменить"))editMessage(m.id,m.content);
      if(action==="3"&&choices.includes("Удалить"))deleteMessage(m.id);
    });
  }
  renderMessageReactions(el,m.reactions||[]);
  $("#messageList").append(el);$("#messageList").scrollTop=$("#messageList").scrollHeight;
}
$("#composerPlus").onclick=()=>pickImage("message");
$("#miniAvatar").onclick=()=>openProfile();$("#profileAvatar").onclick=()=>openProfile();
$("#messageInput").addEventListener("input",()=>{
  if((!state.channel&&!state.dmUser)||!state.socket)return;
  const event=state.dmUser?"dm:typing":"typing";
  const payload=state.dmUser?{toUserId:state.dmUser.id}:{channelId:state.channel.id};
  if(!state.typingActive){state.typingActive=true;state.socket.emit(event+":start",payload)}
  clearTimeout(state.typingTimeout);
  state.typingTimeout=setTimeout(()=>{
    state.typingActive=false;state.socket?.emit(event+":stop",payload);
  },1100);
});
$("#messageForm").onsubmit=async e=>{
  e.preventDefault();const content=$("#messageInput").value.trim();if(!content||(!state.channel&&!state.dmUser))return;$("#messageInput").value="";if(state.typingActive){state.typingActive=false;clearTimeout(state.typingTimeout);state.socket?.emit(state.dmUser?"dm:typing:stop":"typing:stop",state.dmUser?{toUserId:state.dmUser.id}:{channelId:state.channel?.id})}
  try{
    const url=state.dmUser?"/api/dms/"+state.dmUser.id:"/api/channels/"+state.channel.id+"/messages";
    const payload={content};if(state.channel&&state.replyTo)payload.reply_to=state.replyTo.id;
    const d=await api(url,{method:"POST",body:JSON.stringify(payload)});appendMessage(d.message);state.replyTo=null;$("#messageInput").placeholder=state.dmUser?"Написать "+state.dmUser.username+"...":"Написать в #"+(state.channel?.name||"общий")+"...";
  }catch(err){toast(err.message)}
};


async function loadVoiceRooms(){
  const list=$("#voiceRoomList");if(!list||!state.community)return;
  list.innerHTML="";
  try{const d=await api("/api/communities/"+state.community.id+"/voice-rooms");
    d.rooms.forEach(room=>{
      const b=document.createElement("button");b.className="voice-room-item"+(state.voiceRoom?.id===String(room.id)?" active":"");
      b.innerHTML='<span class="room-symbol">◖))</span><span class="room-name"></span><span class="room-count"></span>';
      b.querySelector(".room-name").textContent=room.name;
      b.querySelector(".room-count").textContent=state.voiceRoom?.id===String(room.id)?String(state.voiceMembers.length+1):"";
      b.onclick=()=>joinVoiceRoom(room);list.append(b);
    });
  }catch(e){console.warn("Voice rooms:",e.message)}
}
$("#addVoiceRoom").onclick=async()=>{
  if(!state.community)return toast("Сначала выбери сообщество");
  const name=prompt("Название голосовой комнаты:");if(!name?.trim())return;
  try{await api("/api/communities/"+state.community.id+"/voice-rooms",{method:"POST",body:JSON.stringify({name:name.trim()})});await loadVoiceRooms();toast("Голосовая комната создана")}
  catch(e){toast(e.message)}
};
function renderVoiceMembers(){
  const wrap=$("#voiceParticipants");if(!wrap)return;wrap.innerHTML="";
  const members=[{peerId:"self",username:state.user?.username,self:true},...state.voiceMembers];
  members.forEach(m=>{
    const id=m.self?"self":String(m.peerId),card=document.createElement("div");
    card.className="voice-participant";card.dataset.voiceUser=id;
    const av=document.createElement("span");av.className="user-avatar voice-member-avatar";av.textContent=initials(m.username||"Z");
    const info=document.createElement("div");info.className="voice-participant-info";
    const name=document.createElement("strong");name.textContent=(m.username||"Участник")+(m.self?" (ты)":"");
    const status=document.createElement("small");status.className="voice-speaking-label";status.textContent=state.voiceMeters.get(id)?.speaking?"Говорит":"На связи";
    info.append(name,status);card.append(av,info);
    if(!m.self){
      const audio=document.getElementById("voice-audio-"+id);
      const volumeWrap=document.createElement("label");volumeWrap.className="voice-volume";
      const volumeLabel=document.createElement("span");volumeLabel.textContent="🔊";
      const volume=document.createElement("input");volume.type="range";volume.min="0";volume.max="100";volume.step="1";
      const level=state.voiceVolumes.has(id)?state.voiceVolumes.get(id):100;volume.value=String(level);
      volume.setAttribute("aria-label","Громкость "+(m.username||"участника"));
      volume.title="Громкость: "+level+"%";
      volume.oninput=()=>{const value=Number(volume.value);state.voiceVolumes.set(id,value);volume.title="Громкость: "+value+"%";if(audio)audio.volume=value/100};
      volumeWrap.append(volumeLabel,volume);card.append(volumeWrap);
      if(audio)audio.volume=level/100;
    }
    wrap.append(card);
    if(state.voiceMeters.get(id)?.speaking)card.classList.add("speaking");
  });
  $("#voiceRoomStatus").textContent="Участников: "+members.length;
}
function startVoiceMeterLoop(){
 if(state.voiceMeterFrame)return;
 const tick=()=>{state.voiceMeterFrame=null;for(const [id,meter] of state.voiceMeters){const samples=new Uint8Array(meter.analyser.fftSize);meter.analyser.getByteTimeDomainData(samples);let sum=0;for(let i=0;i<samples.length;i++){const v=(samples[i]-128)/128;sum+=v*v}const speaking=Math.sqrt(sum/samples.length)>0.035;if(speaking!==meter.speaking){meter.speaking=speaking;const card=document.querySelector('[data-voice-user="'+CSS.escape(id)+'"]');if(card){card.classList.toggle("speaking",speaking);const label=card.querySelector(".voice-speaking-label");if(label)label.textContent=speaking?"Говорит":"На связи"}}}if(state.voiceRoom&&state.voiceMeters.size)state.voiceMeterFrame=requestAnimationFrame(tick)};
 state.voiceMeterFrame=requestAnimationFrame(tick);
}
function attachVoiceMeter(stream,id){
 try{if(!state.voiceAudioContext)state.voiceAudioContext=new(window.AudioContext||window.webkitAudioContext)();if(state.voiceAudioContext.state==="suspended")state.voiceAudioContext.resume().catch(()=>{});const source=state.voiceAudioContext.createMediaStreamSource(stream);const analyser=state.voiceAudioContext.createAnalyser();analyser.fftSize=512;analyser.smoothingTimeConstant=.72;source.connect(analyser);state.voiceMeters.set(id,{source,analyser,speaking:false});startVoiceMeterLoop()}catch(e){console.warn("Voice activity meter unavailable",e)}
}
function attachMeteredRemote(remote){
  const peerId=String(remote.id);
  const meta=remote.metadata||{};
  if(!state.voiceMembers.some(m=>m.peerId===peerId))state.voiceMembers.push({peerId,username:meta.username||"Участник"});
  renderVoiceMembers();
  remote.on("stream-added",({stream,metadata})=>{
    if(metadata?.role==="screen"){
      let tile=document.getElementById("voice-screen-"+peerId);
      if(!tile){tile=document.createElement("div");tile.id="voice-screen-"+peerId;tile.className="voice-screen-tile";const video=document.createElement("video");video.autoplay=true;video.playsInline=true;const label=document.createElement("span");label.textContent=(meta.username||"Участник")+" · экран";tile.append(video,label);$("#voiceScreenTiles").append(tile)}
      const video=tile.querySelector("video");video.srcObject=stream;video.play().catch(()=>{});
    }else{
      let audio=document.getElementById("voice-audio-"+peerId);
      if(!audio){audio=document.createElement("audio");audio.id="voice-audio-"+peerId;audio.autoplay=true;audio.playsInline=true;document.body.append(audio)}
      audio.srcObject=stream;audio.volume=(state.voiceVolumes.has(peerId)?state.voiceVolumes.get(peerId):100)/100;audio.play().catch(()=>{});attachVoiceMeter(stream,peerId);
    }
  });
  remote.on("stream-removed",({stream,metadata})=>{
    if(metadata?.role==="screen")document.getElementById("voice-screen-"+peerId)?.remove();
    else {const audio=document.getElementById("voice-audio-"+peerId);if(audio){audio.srcObject=null;audio.remove()}}
    const meter=state.voiceMeters.get(peerId);if(meter){try{meter.source.disconnect()}catch{}state.voiceMeters.delete(peerId)}
  });
}
async function joinVoiceRoom(room){
  if(state.voiceRoom){if(state.voiceRoom.id===String(room.id)){$("#voiceOverlay").classList.remove("hidden");return}return toast("Сначала выйди из текущей голосовой комнаты")};
  if(!navigator.mediaDevices?.getUserMedia)return toast("Браузер не поддерживает голосовые комнаты");
  if(!window.MeteredPeer?.MeteredPeer)return toast("Не удалось загрузить модуль звонков. Обнови страницу");
  try{
    const stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true},video:false});
    state.voiceStream=stream;state.voiceRoom={id:String(room.id),name:room.name};state.voiceMembers=[];
    attachVoiceMeter(stream,"self");
    $("#voiceRoomTitle").textContent=room.name;$("#voiceRoomStatus").textContent="Подключаемся…";
    $("#voiceOverlay").classList.remove("hidden");$("#voiceMute").classList.remove("muted");$("#voiceMute").textContent="🎙 Микрофон включён";
    const peer=new window.MeteredPeer.MeteredPeer({tokenProvider:async()=>{const d=await api("/api/voice/token/"+encodeURIComponent(room.id));return d.token}});
    state.meteredVoicePeer=peer;
    peer.on("peer-joined",({peer:remote})=>attachMeteredRemote(remote));
    peer.on("peer-left",({peer:remote})=>{
      const id=String(remote.id);state.voiceMembers=state.voiceMembers.filter(m=>m.peerId!==id);
      document.getElementById("voice-audio-"+id)?.remove();document.getElementById("voice-screen-"+id)?.remove();
      const meter=state.voiceMeters.get(id);if(meter){try{meter.source.disconnect()}catch{}state.voiceMeters.delete(id)}
      renderVoiceMembers();
    });
    peer.on("state-change",({to})=>{if(state.voiceRoom)$("#voiceRoomStatus").textContent=to==="joined"?"На связи · "+(state.voiceMembers.length+1)+" участников":to==="reconnecting"?"Переподключаемся…":"Подключаемся…"});
    peer.addStream(stream,{role:"voice",label:"microphone"});
    const tokenData=await api("/api/voice/token/"+encodeURIComponent(room.id));
    await peer.join(tokenData.channel);
    renderVoiceMembers();toast("Ты подключился к голосовой комнате");
  }catch(e){
    console.error("Metered voice join failed",e);
    try{await state.meteredVoicePeer?.close()}catch{}
    state.meteredVoicePeer=null;state.voiceStream?.getTracks().forEach(t=>t.stop());state.voiceStream=null;state.voiceRoom=null;
    $("#voiceOverlay").classList.add("hidden");
    toast(e.message||"Не удалось подключиться к голосовой комнате");
  }
}
async function toggleVoiceScreenShare(){
  if(!state.voiceRoom||!state.meteredVoicePeer)return;
  if(state.voiceScreenStream){stopVoiceScreenShare();return}
  if(!navigator.mediaDevices?.getDisplayMedia)return toast("Демонстрация экрана недоступна в этом браузере. На iPhone Safari эта функция ограничена");
  try{
    const stream=await navigator.mediaDevices.getDisplayMedia({video:{frameRate:{ideal:15,max:30}},audio:false});
    const track=stream.getVideoTracks()[0];if(!track){stream.getTracks().forEach(t=>t.stop());return toast("Не удалось получить изображение экрана")}
    state.voiceScreenStream=stream;state.meteredVoicePeer.addStream(stream,{role:"screen",label:"shared screen"});
    const selfTile=$("#voice-screen-self");selfTile.querySelector("video").srcObject=stream;selfTile.classList.remove("hidden");
    track.onended=()=>stopVoiceScreenShare();
    $("#voiceScreenShare").textContent="■ Остановить показ";$("#voiceScreenShare").classList.add("sharing");
    $("#voiceRoomStatus").textContent="Ты показываешь экран";toast("Демонстрация экрана включена");
  }catch(e){if(e.name!=="NotAllowedError")toast("Не удалось начать демонстрацию экрана: "+e.message)}
}
function stopVoiceScreenShare(){
  const stream=state.voiceScreenStream;if(!stream)return;
  try{state.meteredVoicePeer?.removeStream(stream)}catch{}
  stream.getTracks().forEach(t=>t.stop());state.voiceScreenStream=null;
  const selfTile=$("#voice-screen-self");selfTile.querySelector("video").srcObject=null;selfTile.classList.add("hidden");
  $("#voiceScreenShare").textContent="▣ Показать экран";$("#voiceScreenShare").classList.remove("sharing");
  if(state.voiceRoom)$("#voiceRoomStatus").textContent="Участников: "+(state.voiceMembers.length+1);
}
async function leaveVoiceRoom(){
  if(!state.voiceRoom)return;
  stopVoiceScreenShare();
  try{await state.meteredVoicePeer?.close()}catch(e){console.warn("Metered close:",e)}
  state.meteredVoicePeer=null;
  state.voiceMeters.forEach(m=>{try{m.source.disconnect()}catch{}});state.voiceMeters.clear();
  if(state.voiceMeterFrame)cancelAnimationFrame(state.voiceMeterFrame);state.voiceMeterFrame=null;
  if(state.voiceAudioContext){state.voiceAudioContext.close().catch(()=>{});state.voiceAudioContext=null}
  document.querySelectorAll('[id^="voice-audio-"]').forEach(a=>{a.srcObject=null;a.remove()});
  document.querySelectorAll('[id^="voice-screen-"]').forEach(el=>{if(el.id!=="voice-screen-self")el.remove()});
  state.voiceStream?.getTracks().forEach(t=>t.stop());state.voiceStream=null;state.voiceScreenStream=null;
  state.voiceRoom=null;state.voiceMembers=[];$("#voiceOverlay").classList.add("hidden");loadVoiceRooms();
}
$("#voiceLeave").onclick=leaveVoiceRoom;$("#voiceScreenShare").onclick=toggleVoiceScreenShare;
$("#voiceClose").onclick=()=>$("#voiceOverlay").classList.add("hidden");
$("#voiceMute").onclick=()=>{const t=state.voiceStream?.getAudioTracks()[0];if(!t)return;t.enabled=!t.enabled;$("#voiceMute").classList.toggle("muted",!t.enabled);$("#voiceMute").textContent=t.enabled?"🎙 Микрофон включён":"🔇 Микрофон выключен"};


let notificationItems=[];
let notificationFilter="all";
let dmUnreadByUser={};
let notificationSoundEnabled=localStorage.getItem("zuno_notification_sound")!=="off";
let notificationAudioContext=null;
function syncNotificationControls(){
  const sound=$("#notificationSoundToggle");if(sound){sound.textContent="Звук: "+(notificationSoundEnabled?"вкл.":"выкл.");sound.setAttribute("aria-pressed",String(notificationSoundEnabled));}
  const desktop=$("#enableDesktopNotifications");if(desktop){desktop.textContent=("Notification" in window&&Notification.permission==="granted")?"Системные: включены":"Разрешить системные";desktop.disabled=!("Notification" in window);}
}
function playNotificationTone(kind="message"){
  if(!notificationSoundEnabled)return;
  try{
    const AudioCtx=window.AudioContext||window.webkitAudioContext;if(!AudioCtx)return;
    notificationAudioContext=notificationAudioContext||new AudioCtx();
    if(notificationAudioContext.state==="suspended")notificationAudioContext.resume();
    const now=notificationAudioContext.currentTime;
    const osc=notificationAudioContext.createOscillator(),gain=notificationAudioContext.createGain();
    osc.type="sine";osc.frequency.setValueAtTime(kind==="call"?660:kind==="friend"?560:740,now);
    osc.frequency.exponentialRampToValueAtTime(kind==="call"?880:kind==="friend"?740:990,now+.12);
    gain.gain.setValueAtTime(.0001,now);gain.gain.exponentialRampToValueAtTime(.075,now+.018);gain.gain.exponentialRampToValueAtTime(.0001,now+.22);
    osc.connect(gain);gain.connect(notificationAudioContext.destination);osc.start(now);osc.stop(now+.23);
  }catch(error){console.debug("Notification sound unavailable",error)}
}
function showDesktopNotification(n){
  if(!("Notification" in window)||Notification.permission!=="granted"||document.visibilityState==="visible")return;
  const label=notificationLabel(n);
  try{const notice=new Notification("ZUNO · "+label.title,{body:label.body,tag:"zuno-"+n.id});notice.onclick=()=>{window.focus();notice.close();};}catch(error){console.debug("Desktop notification unavailable",error)}
}
function notificationLabel(n){
  const who=n.actor?.username||"Пользователь";
  if(n.kind==="friend_request")return {title:"Новая заявка в друзья",body:who+" хочет добавить тебя"};
  if(n.kind==="friend_accepted")return {title:"Заявка принята",body:who+" теперь у тебя в друзьях"};
  if(n.kind==="dm")return {title:"Новое сообщение",body:who+": "+(n.payload?.preview||"Отправил тебе сообщение")};
  return {title:"Уведомление",body:who};
}
function renderNotifications(){
  const list=$("#notificationsList");if(!list)return;list.innerHTML="";
  const unread=notificationItems.filter(n=>!n.read_at).length;
  const badge=$("#notificationBadge");badge.textContent=unread>99?"99+":String(unread);badge.classList.toggle("hidden",!unread);
  const filtered=notificationItems.filter(n=>{
    if(notificationFilter==="unread")return !n.read_at;
    if(notificationFilter==="messages")return n.kind==="dm";
    if(notificationFilter==="friends")return n.kind==="friend_request"||n.kind==="friend_accepted";
    return true;
  });
  document.querySelectorAll("[data-notification-filter]").forEach(button=>button.classList.toggle("active",button.dataset.notificationFilter===notificationFilter));
  if(!filtered.length){const empty=document.createElement("p");empty.className="notification-empty";empty.textContent=notificationItems.length?(notificationFilter==="unread"?"Непрочитанных уведомлений нет":notificationFilter==="messages"?"Пока нет сообщений":notificationFilter==="friends"?"Пока нет событий с друзьями":"Здесь пока пусто"):"Пока уведомлений нет";list.append(empty);return}
  filtered.forEach(n=>{
    const row=document.createElement("button");row.type="button";row.className="notification-item"+(!n.read_at?" unread":"");
    const avatar=document.createElement("span");avatar.className="notification-avatar";avatar.textContent=initials(n.actor?.username||"Z");
    const copy=document.createElement("span");copy.className="notification-copy";
    const label=notificationLabel(n);const title=document.createElement("b");title.textContent=label.title;
    const body=document.createElement("span");body.textContent=label.body;
    const time=document.createElement("time");time.textContent=new Date(n.created_at).toLocaleString("ru-RU",{day:"2-digit",month:"short",hour:"2-digit",minute:"2-digit"});
    copy.append(title,body,time);row.append(avatar,copy);
    row.onclick=async()=>{
      if(!n.read_at){try{await api("/api/notifications/"+n.id+"/read",{method:"PATCH"});n.read_at=new Date().toISOString();renderNotifications()}catch(e){toast(e.message)}}
      $("#notificationsPanel").classList.add("hidden");
      if(n.kind==="friend_request")await showFriends();
      else if(n.actor&&n.kind==="dm")await openDm(n.actor);
      else if(n.actor&&n.kind==="friend_accepted")await openDm(n.actor);
    };
    list.append(row);
  });
}
async function loadNotifications(){
  try{const d=await api("/api/notifications");notificationItems=d.notifications||[];renderNotifications()}
  catch(e){console.warn("Notifications unavailable",e.message)}
}
$("#notificationsButton").onclick=async()=>{$("#notificationsPanel").classList.toggle("hidden");if(!$("#notificationsPanel").classList.contains("hidden"))await loadNotifications()};
document.querySelectorAll("[data-notification-filter]").forEach(button=>button.addEventListener("click",()=>{notificationFilter=button.dataset.notificationFilter;renderNotifications()}));
$("#notificationSoundToggle").onclick=()=>{notificationSoundEnabled=!notificationSoundEnabled;localStorage.setItem("zuno_notification_sound",notificationSoundEnabled?"on":"off");syncNotificationControls();if(notificationSoundEnabled)playNotificationTone("message")};
$("#enableDesktopNotifications").onclick=async()=>{if(!("Notification" in window)){toast("Браузер не поддерживает системные уведомления");return}try{const permission=await Notification.requestPermission();syncNotificationControls();toast(permission==="granted"?"Системные уведомления включены": "Разрешение на уведомления не выдано")}catch(e){toast("Не удалось запросить разрешение")}};
syncNotificationControls();
$("#markAllNotifications").onclick=async()=>{
  try{await api("/api/notifications/read-all",{method:"POST"});notificationItems.forEach(n=>n.read_at=n.read_at||new Date().toISOString());renderNotifications()}
  catch(e){toast(e.message)}
};
document.addEventListener("click",e=>{if(!e.target.closest("#notificationsPanel")&&!e.target.closest("#notificationsButton"))$("#notificationsPanel")?.classList.add("hidden")});

function formatLastSeen(date){
  const seconds=Math.max(0,Math.floor((Date.now()-date.getTime())/1000));
  if(seconds<60)return "только что";
  if(seconds<3600)return Math.floor(seconds/60)+" мин. назад";
  if(seconds<86400)return Math.floor(seconds/3600)+" ч. назад";
  return "был(а) "+date.toLocaleDateString("ru-RU",{day:"numeric",month:"short"});
}
async function showFriends(){
  $("#dmBackButton").classList.add("hidden");
  $("#startAudioCall").classList.add("hidden");$("#startVideoCall").classList.add("hidden");
  if(state.socket&&state.channel)state.socket.emit("channel:leave",state.channel.id);
  closeMobileSidebar();state.friendsMode=true;state.dmUser=null;state.channel=null;
  $("#welcome").classList.add("hidden");$("#messageList").classList.add("hidden");$("#messageForm").classList.add("hidden");
  $("#friendsView").classList.remove("hidden");$("#channelTitle").textContent="Друзья";
  $("#friendNotice").textContent="";
  try{
    const [d,unreadData,recentData]=await Promise.all([api("/api/friends"),api("/api/dms/unread"),api("/api/dms/recent")]);
    dmUnreadByUser=unreadData.unread||{};
    $("#friendsList").innerHTML="";$("#incomingList").innerHTML="";
    $("#recentDmsList").innerHTML="";
    if(!recentData.conversations.length)$("#recentDmsList").innerHTML='<p class="empty-friends">Переписки появятся здесь после первого сообщения.</p>';
    recentData.conversations.forEach(c=>{const row=document.createElement("button");row.type="button";row.className="recent-dm-row";const avatar=document.createElement("span");avatar.className="user-avatar";avatar.textContent=initials(c.username);if(c.avatar)applyAvatar(avatar,c.avatar);const info=document.createElement("span");info.className="recent-dm-info";const name=document.createElement("b");name.textContent=c.username;const preview=document.createElement("small");preview.textContent=c.last_message||"Вложение";const time=document.createElement("time");time.textContent=new Date(c.last_message_at).toLocaleString("ru-RU",{day:"numeric",month:"short",hour:"2-digit",minute:"2-digit"});info.append(name,preview);row.append(avatar,info,time);if(Number(c.unread_count)){const badge=document.createElement("span");badge.className="dm-unread-badge";badge.textContent=Number(c.unread_count)>99?"99+":String(c.unread_count);row.append(badge)}row.onclick=()=>openDm({id:c.id,username:c.username,avatar:c.avatar});$("#recentDmsList").append(row)});
    if(!d.friends.length)$("#friendsList").innerHTML='<p class="empty-friends">Пока здесь пусто. Добавь друга по никнейму.</p>';
    d.friends.forEach(f=>{
      const row=document.createElement("button");row.className="friend-row";
      const av=document.createElement("span");av.className="user-avatar";av.textContent=initials(f.username);
      const info=document.createElement("span");info.className="friend-info";const name=document.createElement("b");name.textContent=f.username;const status=document.createElement("small");
      const presenceLabels={online:"В сети",idle:"Не активен",dnd:"Не беспокоить",offline:"Не в сети"};
      status.textContent=presenceLabels[f.status]||"Не в сети";status.className="friend-presence friend-presence-"+(f.status||"offline");
      if((!f.status||f.status==="offline")&&f.last_seen_at){const seen=new Date(f.last_seen_at);if(!Number.isNaN(seen.getTime()))status.textContent+=" · "+formatLastSeen(seen)}
      info.append(name,status);
      const dm=document.createElement("span");dm.className="friend-dm";dm.textContent="Написать ↗";row.append(av,info,dm);
      const unread=Number(dmUnreadByUser[String(f.id)]||0);if(unread){const badge=document.createElement("span");badge.className="dm-unread-badge";badge.textContent=unread>99?"99+":String(unread);row.append(badge)}
      row.onclick=()=>openDm(f);$("#friendsList").append(row);
    });
    if(!d.incoming.length)$("#incomingList").innerHTML='<p class="empty-friends">Нет новых заявок.</p>';
    d.incoming.forEach(f=>{
      const row=document.createElement("div");row.className="friend-row";
      const info=document.createElement("span");info.className="friend-info";const name=document.createElement("b");name.textContent=f.username;const small=document.createElement("small");small.textContent="Хочет добавить тебя";info.append(name,small);
      const accept=document.createElement("button");accept.className="primary friend-accept";accept.textContent="Принять";accept.onclick=async()=>{try{await api("/api/friends/"+f.id+"/accept",{method:"POST"});await showFriends()}catch(e){toast(e.message)}};
      row.append(info,accept);$("#incomingList").append(row);
    });
  }catch(e){toast(e.message)}
}
async function openDm(friend){
  $("#dmBackButton").classList.remove("hidden");
  if(state.typingActive){state.typingActive=false;clearTimeout(state.typingTimeout);state.socket?.emit(state.dmUser?"dm:typing:stop":"typing:stop",state.dmUser?{toUserId:state.dmUser.id}:{channelId:state.channel?.id})}
  if(state.socket&&state.channel)state.socket.emit("channel:leave",state.channel.id);
  state.dmUser=friend;state.channel=null;state.friendsMode=false;$("#typingIndicator").textContent="";$("#typingIndicator").classList.remove("visible");
  $("#startAudioCall").classList.remove("hidden");$("#startVideoCall").classList.remove("hidden");
  $("#friendsView").classList.add("hidden");$("#welcome").classList.add("hidden");
  $("#messageList").classList.remove("hidden");$("#messageForm").classList.remove("hidden");
  $("#channelTitle").textContent=friend.username;$("#messageInput").placeholder="Написать "+friend.username+"...";
  $("#messageList").innerHTML="";
  try{const d=await api("/api/dms/"+friend.id);dmUnreadByUser[String(friend.id)]=0;d.messages.forEach(m=>appendMessage({...m,user:{username:m.username}}))}
  catch(e){toast(e.message)}
}
$("#dmBackButton").onclick=showFriends;
$("#friendsButton").onclick=showFriends;
$("#settingsButton").onclick=openSettings;
$("#settingsButtonSide").onclick=openSettings;
$("#searchButton").onclick=openSearch;
$("#mobileMenuButton").onclick=()=>{document.body.classList.add("mobile-sidebar-open");$("#mobileSidebarBackdrop").classList.remove("hidden")};
$("#mobileSidebarBackdrop").onclick=closeMobileSidebar;
$("#friendSearch").oninput=()=>{const q=$("#friendSearch").value.trim().toLocaleLowerCase();document.querySelectorAll("#friendsList .friend-row").forEach(row=>{row.classList.toggle("hidden",!row.textContent.toLocaleLowerCase().includes(q))});document.querySelectorAll("#recentDmsList .recent-dm-row").forEach(row=>{row.classList.toggle("hidden",!row.textContent.toLocaleLowerCase().includes(q))})};
$("#sendFriendRequest").onclick=async()=>{
  const username=$("#friendUsername").value.trim();if(!username)return;
  try{const d=await api("/api/friends/request",{method:"POST",body:JSON.stringify({username})});$("#friendUsername").value="";$("#friendNotice").textContent=d.message||"Готово";await showFriends()}
  catch(e){$("#friendNotice").textContent=e.message}
};


function showCallOverlay(){ $("#callOverlay").classList.remove("hidden"); }
function setCallStatus(value){const el=$("#callStatus");if(el)el.textContent=value}
function startCallClock(c){
  if(!c||c.clockStarted)return;c.clockStarted=true;c.startedAt=Date.now();
  const el=$("#callDuration");el.classList.remove("hidden");
  const tick=()=>{if(state.call!==c)return;const sec=Math.floor((Date.now()-c.startedAt)/1000);el.textContent=String(Math.floor(sec/60)).padStart(2,"0")+":"+String(sec%60).padStart(2,"0")};
  tick();c.clockTimer=setInterval(tick,1000);
}
function callMediaError(error){
  if(error?.name==="NotAllowedError"||error?.name==="PermissionDeniedError")return "Разреши доступ к микрофону и камере в настройках браузера";
  if(error?.name==="NotFoundError"||error?.name==="DevicesNotFoundError")return "Не найдены микрофон или камера";
  if(error?.name==="NotReadableError"||error?.name==="TrackStartError")return "Устройство уже используется другим приложением";
  return "Не удалось включить устройства: "+(error?.message||"неизвестная ошибка");
}
function hideCallOverlay(){ $("#callOverlay").classList.add("hidden"); }
function onIncomingCall(data){
  if(state.call){state.socket.emit("call:reject",{callId:data.callId});return;}
  state.call={...data,incoming:true,accepted:false,pc:null,localStream:null,remoteStream:null,pendingIce:[]};
  $("#callTitle").textContent=data.from.username;$("#callAvatar").textContent=initials(data.from.username);$("#callDuration").classList.add("hidden");$("#callDuration").textContent="00:00";
  $("#callStatus").textContent=data.mode==="video"?"Входящий видеозвонок":"Входящий аудиозвонок";
  $("#callAccept").classList.remove("hidden");$("#callReject").classList.remove("hidden");
  $("#callMute").classList.add("hidden");$("#callCamera").classList.add("hidden");$("#callHangup").classList.add("hidden");
  $("#callVideoStage").classList.toggle("audio-only",data.mode==="audio");
  showCallOverlay();
}
async function prepareCallMedia(){
  const c=state.call;
  if(!c)throw new Error("Звонок уже завершён");
  c.localStream=await navigator.mediaDevices.getUserMedia({audio:true,video:c.mode==="video"});
  $("#localVideo").srcObject=c.localStream;
  $("#callMute").classList.remove("hidden");$("#callHangup").classList.remove("hidden");
  $("#callScreenShare").classList.remove("hidden");
  if(c.mode==="video")$("#callCamera").classList.remove("hidden");
  return c.localStream;
}
function makePeerConnection(){
  const c=state.call;
  c.pc=new RTCPeerConnection({iceServers:[{urls:"stun:stun.l.google.com:19302"},{urls:"stun:stun1.l.google.com:19302"}]});
  c.localStream.getTracks().forEach(track=>{
    const sender=c.pc.addTrack(track,c.localStream);
    if(track.kind==="video")c.cameraSender=sender;
  });
  if(!c.cameraSender)c.cameraSender=c.pc.addTransceiver("video",{direction:"sendrecv"}).sender;
  c.pc.onicecandidate=e=>{if(e.candidate)state.socket.emit("call:signal",{callId:c.callId,payload:{candidate:e.candidate}})};
  c.pc.ontrack=e=>{
    c.remoteStream=e.streams[0]||c.remoteStream||new MediaStream();if(!e.streams[0]&&!c.remoteStream.getTracks().includes(e.track))c.remoteStream.addTrack(e.track);$("#remoteVideo").srcObject=c.remoteStream;$("#remoteAudio").srcObject=c.remoteStream;
    if(c.mode==="video"&&e.track.kind==="video")$("#callVideoStage").classList.add("has-remote");else if(c.mode==="audio")$("#callVideoStage").classList.remove("has-remote");
    if(c.pc.connectionState==="connected"){setCallStatus("На связи");startCallClock(c)}
  };
  c.pc.onconnectionstatechange=()=>{
    if(!c.pc||state.call!==c)return;
    if(c.pc.connectionState==="connected"){setCallStatus("На связи");startCallClock(c)}
    else if(c.pc.connectionState==="connecting")setCallStatus("Соединяемся…");
    else if(c.pc.connectionState==="disconnected")setCallStatus("Восстанавливаем соединение…");
    else if(c.pc.connectionState==="failed")setCallStatus("Не удалось установить соединение");
  };
}
async function startCall(mode){
  if(!state.dmUser||!state.socket?.connected)return toast("Открой личный чат и дождись подключения");
  if(state.call)return toast("Ты уже участвуешь в звонке");
  if(!navigator.mediaDevices?.getUserMedia)return toast("Браузер не поддерживает звонки");
  state.call={peer:state.dmUser,mode,incoming:false,accepted:false,pc:null,localStream:null,remoteStream:null,pendingIce:[]};
  try{
    await prepareCallMedia();
    $("#callTitle").textContent=state.dmUser.username;$("#callAvatar").textContent=initials(state.dmUser.username);$("#callDuration").classList.add("hidden");$("#callDuration").textContent="00:00";setCallStatus("Вызов...");
    $("#callAccept").classList.add("hidden");$("#callReject").classList.add("hidden");$("#callCamera").classList.toggle("hidden",mode!=="video");
    $("#callVideoStage").classList.toggle("audio-only",mode==="audio");showCallOverlay();
    state.socket.emit("call:invite",{toUserId:state.dmUser.id,mode});
  }catch(e){finishCall("",false);toast(callMediaError(e))}
}
async function acceptCall(){
  const c=state.call;if(!c)return;
  try{
    await prepareCallMedia();makePeerConnection();c.accepted=true;
    $("#callAccept").classList.add("hidden");$("#callReject").classList.add("hidden");setCallStatus("Подключаемся…");
    state.socket.emit("call:accept",{callId:c.callId});
  }catch(e){toast(callMediaError(e));state.socket.emit("call:reject",{callId:c.callId});finishCall("",false)}
}
async function onCallAccepted(data){
  const c=state.call;if(!c||c.callId!==data.callId)return;
  c.accepted=true;
  if(!c.pc)makePeerConnection();
  if(data.role==="caller"){
    try{const offer=await c.pc.createOffer();await c.pc.setLocalDescription(offer);state.socket.emit("call:signal",{callId:c.callId,payload:{description:c.pc.localDescription}});setCallStatus("Соединяемся…");
    }catch{toast("Не удалось создать соединение");finishCall("",true)}
  }
}
async function onCallSignal({callId,payload}){
  const c=state.call;if(!c||c.callId!==callId||!c.pc)return;
  try{
    if(payload.description){
      await c.pc.setRemoteDescription(payload.description);
      while(c.pendingIce.length)await c.pc.addIceCandidate(c.pendingIce.shift());
      if(payload.description.type==="offer"){
        const answer=await c.pc.createAnswer();await c.pc.setLocalDescription(answer);
        state.socket.emit("call:signal",{callId,payload:{description:c.pc.localDescription}});
      }
    }else if(payload.candidate){
      if(c.pc.remoteDescription)await c.pc.addIceCandidate(payload.candidate);else c.pendingIce.push(payload.candidate);
    }
  }catch(e){console.error("Call signaling error",e);$("#callStatus").textContent="Ошибка соединения"}
}
function finishCall(message="",notify=true){
  const c=state.call;if(!c)return;
  if(c.clockTimer)clearInterval(c.clockTimer);
  if(notify&&c.callId)state.socket?.emit("call:end",{callId:c.callId});
  if(c.screenStream)c.screenStream.getTracks().forEach(t=>t.stop());
  if(c.localStream)c.localStream.getTracks().forEach(t=>t.stop());
  if(c.pc)c.pc.close();
  $("#callScreenShare").classList.remove("active");
  $("#callScreenShare").textContent="Показать экран";
  $("#localVideo").srcObject=null;$("#remoteVideo").srcObject=null;$("#remoteAudio").srcObject=null;$("#callVideoStage").classList.remove("has-remote");$("#callDuration").classList.add("hidden");$("#callDuration").textContent="00:00";
  $("#callMute").classList.remove("muted");$("#callCamera").classList.remove("muted");
  state.call=null;hideCallOverlay();if(message)toast(message);
}
$("#startAudioCall").onclick=()=>startCall("audio");
$("#startVideoCall").onclick=()=>startCall("video");
$("#callAccept").onclick=acceptCall;
$("#callReject").onclick=()=>{if(state.call?.callId)state.socket.emit("call:reject",{callId:state.call.callId});finishCall("Вызов отклонён",false)};
$("#callHangup").onclick=()=>finishCall("Звонок завершён",true);
$("#callMute").onclick=()=>{
  const t=state.call?.localStream?.getAudioTracks()[0];if(!t)return;t.enabled=!t.enabled;
  $("#callMute").classList.toggle("muted",!t.enabled);$("#callMute").textContent=t.enabled?"Микрофон":"Микрофон выкл.";
};
$("#callCamera").onclick=()=>{
  const t=state.call?.localStream?.getVideoTracks()[0];if(!t)return;t.enabled=!t.enabled;
  $("#callCamera").classList.toggle("muted",!t.enabled);$("#callCamera").textContent=t.enabled?"Камера":"Камера выкл.";
};
$("#callScreenShare").onclick=async()=>{
  const c=state.call;if(!c?.pc)return;
  if(c.screenStream){
    const track=c.localStream?.getVideoTracks()[0]||null;
    try{await c.cameraSender.replaceTrack(track)}catch(e){toast("Не удалось вернуть камеру");return}
    c.screenStream.getTracks().forEach(t=>t.stop());c.screenStream=null;
    $("#callScreenShare").classList.remove("active");$("#callScreenShare").textContent="Показать экран";
    $("#localVideo").srcObject=c.localStream;$("#callVideoStage").classList.toggle("audio-only",c.mode==="audio");
    return;
  }
  if(!navigator.mediaDevices?.getDisplayMedia)return toast("Демонстрация экрана не поддерживается этим браузером");
  try{
    c.screenStream=await navigator.mediaDevices.getDisplayMedia({video:{frameRate:{ideal:15,max:30}},audio:false});
    const track=c.screenStream.getVideoTracks()[0];
    await c.cameraSender.replaceTrack(track);
    $("#localVideo").srcObject=c.screenStream;$("#callVideoStage").classList.remove("audio-only");
    $("#callScreenShare").classList.add("active");$("#callScreenShare").textContent="Остановить показ";
    track.onended=async()=>{
      if(state.call!==c)return;
      const camera=c.localStream?.getVideoTracks()[0]||null;
      try{await c.cameraSender.replaceTrack(camera)}catch{}
      c.screenStream?.getTracks().forEach(t=>t.stop());c.screenStream=null;
      $("#localVideo").srcObject=c.localStream;$("#callScreenShare").classList.remove("active");$("#callScreenShare").textContent="Показать экран";
      $("#callVideoStage").classList.toggle("audio-only",c.mode==="audio");
    };
  }catch(e){c.screenStream?.getTracks().forEach(t=>t.stop());c.screenStream=null;if(e.name!=="NotAllowedError")toast("Не удалось начать демонстрацию экрана")}
};

function applyTheme(theme){
  const value=theme==="light"?"light":"dark";
  document.documentElement.dataset.theme=value;
  localStorage.setItem("zuno_theme",value);
}
async function profileStatusLabel(status){
  return ({online:"В сети",idle:"Не активен",dnd:"Не беспокоить",invisible:"Невидимый"})[status]||"Не в сети";
}
function paintProfileAvatar(el,url,username){
  el.textContent=url?"":initials(username||"Z");
  el.style.backgroundImage=url?"url('"+url+"')":"";
}
function renderProfileAchievements(items){
  const root=$("#profileAchievements");
  root.replaceChildren();
  (items||[]).forEach(item=>{
    const card=document.createElement("div");
    card.className="profile-achievement"+(item.unlocked?" is-unlocked":" is-locked");
    const icon=document.createElement("span");icon.className="achievement-icon";icon.textContent=item.icon||"✦";
    const body=document.createElement("div");body.className="achievement-copy";
    const title=document.createElement("b");title.textContent=item.title||"Достижение";
    const description=document.createElement("small");description.textContent=item.description||"";
    body.append(title,description);
    const progress=document.createElement("div");progress.className="achievement-progress";
    const fill=document.createElement("span");fill.style.width=(item.target?Math.min(100,Math.floor((item.current/item.target)*100)):0)+"%";
    const count=document.createElement("small");count.className="achievement-progress-count";count.textContent=String(item.current??0)+" / "+String(item.target??1);
    progress.append(fill);body.append(progress,count);
    const stateMark=document.createElement("span");stateMark.className="achievement-state";stateMark.textContent=item.unlocked?"✓":"🔒";
    card.append(icon,body,stateMark);root.append(card);
  });
  if(!items||!items.length){const empty=document.createElement("p");empty.className="muted";empty.textContent="Пока нет достижений";root.append(empty)}
}
async function openProfile(userId=null){
  const own=!userId||String(userId)===String(state.user.id);
  try{
    let p;
    if(own){
      const d=await api("/api/users/"+state.user.id);p=d.profile;state.user={...state.user,...p};
    }else{
      const d=await api("/api/users/"+userId);p=d.profile;
    }
    const overlay=$("#profileOverlay");overlay.classList.remove("hidden");
    $("#profileCardName").textContent=p.username||"Пользователь";
    $("#profileCardHandle").textContent="@"+(p.username||"user");
    $("#profileCardStatus").textContent=p.custom_status||"";
    $("#profileCardBio").textContent=p.bio||"Пользователь пока ничего не рассказал о себе.";
    renderProfileAchievements(p.achievements);
    $("#profileFriendCount").textContent=String(p.stats?.friends??0);
    $("#profileCommunityCount").textContent=String(p.stats?.communities??0);
    $("#profileMessageCount").textContent=String(p.stats?.messages??0);
    $("#profileLevel").textContent=String(p.progress?.level??1);
    const userLevel=p.progress?.level??1;
    $("#profileRankTitle").textContent=userLevel>=50?"Легенда":userLevel>=35?"Мастер":userLevel>=20?"Эксперт":userLevel>=10?"Активист":userLevel>=5?"Участник":"Новичок";
    $("#profileXp").textContent=String(p.progress?.xp??0)+" XP";
    $("#profileXpNext").textContent=String(p.progress?.current??0)+" / "+String(p.progress?.required??100)+" XP до уровня "+String((p.progress?.level??1)+1);
    $("#profileXpBar").style.width=String(p.progress?.percent??0)+"%";
    $("#profileCardSince").textContent=p.created_at?new Date(p.created_at).toLocaleDateString("ru-RU",{day:"numeric",month:"long",year:"numeric"}):"Недавно";
    $("#profileCardBanner").style.backgroundImage=p.banner?"linear-gradient(180deg,#14141a22,#14141a88),url('"+p.banner+"')":"";
    paintProfileAvatar($("#profileCardAvatar"),p.avatar,p.username);
    $("#profileStatusDot").dataset.status=p.status||"offline";
    $("#profileStatusDot").className="profile-status-dot status-"+(p.status||"offline");
    $("#profileAvatarEdit").classList.toggle("hidden",!own);
    $("#profileVisitorActions").classList.toggle("hidden",own);
    $("#profilePresenceLabel").textContent=({online:"● В сети",idle:"◷ Не активен",dnd:"⊘ Не беспокоить",invisible:"Не в сети",offline:"Не в сети"})[p.status||"offline"]||"Не в сети";
    $("#profileBannerEdit").classList.toggle("hidden",!own);
    $("#profileEditToggle").classList.toggle("hidden",!own);
    $("#profileReadView").classList.remove("hidden");$("#profileEditPanel").classList.add("hidden");
    if(own){
      $("#profileEditStatus").value=p.custom_status||"";
      $("#profileEditBio").value=p.bio||"";
      $("#profileEditPresence").value=p.status||"online";
    }else{
      let isFriend=false;
      try{const friends=await api("/api/friends");isFriend=(friends.friends||[]).some(friend=>String(friend.id)===String(p.id));}catch{}
      const messageButton=$("#profileMessageButton"),friendButton=$("#profileFriendButton");
      messageButton.disabled=!isFriend;messageButton.textContent=isFriend?"✉ Написать сообщение":"✉ Сначала добавь в друзья";
      friendButton.classList.toggle("hidden",isFriend);
      messageButton.onclick=()=>{if(isFriend){closeProfile();openDm({id:p.id,username:p.username,avatar:p.avatar})}};
      friendButton.onclick=async()=>{friendButton.disabled=true;try{await api("/api/friends/request",{method:"POST",body:JSON.stringify({username:p.username})});friendButton.textContent="✓ Заявка отправлена";toast("Заявка отправлена")}catch(error){toast(error.message);friendButton.disabled=false}};
    }
    $("#profileCardAvatar").onclick=()=>{if(own)pickImage("avatar")};
    $("#profileBannerEdit").onclick=()=>pickImage("banner");
    $("#profileAvatarEdit").onclick=()=>pickImage("avatar");
    $("#profileEditToggle").onclick=()=>{$("#profileReadView").classList.add("hidden");$("#profileEditPanel").classList.remove("hidden")};
    $("#profileEditCancel").onclick=()=>{$("#profileEditPanel").classList.add("hidden");$("#profileReadView").classList.remove("hidden")};
  }catch(e){toast(e.message||"Не удалось открыть профиль")}
}
function closeProfile(){$("#profileOverlay").classList.add("hidden");$("#profileEditPanel").classList.add("hidden");$("#profileReadView").classList.remove("hidden")}
$("#profileClose").onclick=closeProfile;$("#profileBackdrop").onclick=closeProfile;
$("#profileEditPanel").onsubmit=async e=>{
  e.preventDefault();
  try{
    const payload={bio:$("#profileEditBio").value.trim(),custom_status:$("#profileEditStatus").value.trim(),status:$("#profileEditPresence").value};
    const d=await api("/api/me/profile",{method:"PATCH",body:JSON.stringify(payload)});
    state.user={...state.user,...d.user};
    toast("Профиль обновлён");await openProfile();
  }catch(err){toast(err.message)}
};
function openSettings(){openProfile()}

function openSearch(){
  $("#modal").classList.remove("hidden");
  $("#modalEyebrow").textContent="ПОИСК ZUNO";
  $("#modalTitle").textContent="Найти сообщения и людей";
  $("#modalText").textContent="Поиск учитывает только сообщения в сообществах, где ты состоишь.";
  $("#modalLabel").textContent="Поисковый запрос";
  $("#modalInput").placeholder="Например, встреча или mitsu";
  $("#modalInput").value="";$("#modalInput").maxLength=80;
  $("#modalError").textContent="";$("#modalResults").innerHTML="";
  $("#modalSubmit").textContent="Найти";$("#modalForm").dataset.mode="search";
  setTimeout(()=>$("#modalInput").focus(),50);
}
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
    if(mode==="search"){
      const d=await api("/api/search?q="+encodeURIComponent($("#modalInput").value.trim()));
      const wrap=$("#modalResults");wrap.innerHTML="";
      const heading=document.createElement("b");heading.textContent="Сообщения";wrap.append(heading);
      if(!d.messages.length){const empty=document.createElement("p");empty.textContent="Совпадений в сообщениях нет";wrap.append(empty)}
      d.messages.forEach(m=>{
        const b=document.createElement("button");b.type="button";b.className="search-result";
        const title=document.createElement("b");title.textContent="#"+m.channel_name+" · "+m.username;
        const snippet=document.createElement("span");snippet.textContent=m.content;
        b.append(title,snippet);b.onclick=async()=>{
          const community=state.communities.find(c=>String(c.id)===String(m.community_id));
          if(community){await selectCommunity(community);const ch=state.channels.find(c=>String(c.id)===String(m.channel_id));if(ch)await selectChannel(ch);$("#modal").classList.add("hidden")}
          else toast("Сообщество больше недоступно");
        };wrap.append(b);
      });
      const people=document.createElement("b");people.textContent="Пользователи";wrap.append(people);
      d.users.forEach(u=>{const b=document.createElement("button");b.type="button";b.className="search-result";b.textContent="@"+u.username;b.onclick=async()=>{try{const profile=await api("/api/users/"+u.id);const p=profile.profile;$("#modalTitle").textContent="@"+p.username;$("#modalText").textContent=(p.custom_status||"")+(p.bio?" · "+p.bio:"")||"Профиль пока пуст";$("#modalResults").innerHTML="";$("#modalError").textContent="Статус: "+(p.status||"неизвестен")+" · В ZUNO с "+new Date(p.created_at).toLocaleDateString("ru-RU")}catch(e){toast(e.message)}};wrap.append(b)});
      $("#modalError").textContent=d.messages.length||d.users.length?"":"Ничего не найдено";
      return;
    }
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
$("#addChannel").onclick=async()=>{
  if(!state.community)return toast("Сначала выбери сообщество");
  if(state.community.role!=="owner"&&state.community.role!=="admin"&&state.community.role!=="moderator")return toast("Недостаточно прав для создания канала");
  const name=prompt("Название текстового канала:");
  if(!name?.trim())return;
  try{
    await api("/api/communities/"+state.community.id+"/channels",{method:"POST",body:JSON.stringify({name:name.trim()})});
    const d=await api("/api/communities/"+state.community.id+"/channels");
    state.channels=d.channels;
    $("#channelList").innerHTML="";
    state.channels.forEach(ch=>{
      const b=document.createElement("button");b.className="channel-item";b.innerHTML='<span>#</span><span></span>';
      b.lastChild.textContent=ch.name;b.onclick=()=>selectChannel(ch);$("#channelList").append(b);
    });
    const created=state.channels.find(ch=>ch.name===name.trim());
    if(created)await selectChannel(created);
    toast("Канал создан");
  }catch(e){toast(e.message)}
};
$("#logout").onclick=()=>{leaveVoiceRoom();localStorage.removeItem("zuno_token");state.token=null;state.user=null;location.reload()};
(async()=>{
  if(state.token){try{const d=await api("/api/me");state.user=d.user;state.preferences=d.preferences||{};applyTheme(state.preferences.theme||localStorage.getItem("zuno_theme")||"dark");await bootChat()}catch{localStorage.removeItem("zuno_token");state.token=null;showAuth()}}
  else showAuth();
})();
