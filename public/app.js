const $ = s => document.querySelector(s);
const state = { token: localStorage.getItem("zuno_token"), user: null, communities: [], community: null, channels: [], channel: null, dmUser: null, friendsMode: false, socket: null, call: null, mode: "login", voiceRoom: null, voiceStream: null, voicePeers: new Map(), voiceScreenStream: null, voiceScreenSenders: new Map(), voiceMembers: [], voiceAudioContext: null, voiceMeters: new Map(), voiceMeterFrame: null, preferences: {}, replyTo: null, friendPresence: new Map(), typingPeers: new Map(), typingTimeout: null, typingActive: false };
const api = async (url, options={}) => {
  const res = await fetch(url,{...options,headers:{"Content-Type":"application/json",...(state.token?{Authorization:"Bearer "+state.token}:{}),...(options.headers||{})}});
  const data = await res.json().catch(()=>({}));
  if(!res.ok) throw new Error(data.error || "Что-то пошло не так");
  return data;
};
function toast(text){const el=$("#toast");el.textContent=text;el.classList.add("show");setTimeout(()=>el.classList.remove("show"),2600)}
function initials(s="Z"){return s.slice(0,1).toUpperCase()}
function closeMobileSidebar(){document.body.classList.remove("mobile-sidebar-open");$("#mobileSidebarBackdrop")?.classList.add("hidden")}
function showAuth(){$("#authView").classList.remove("hidden");$("#chatView").classList.add("hidden")}
function showChat(){
  $("#authView").classList.add("hidden");$("#chatView").classList.remove("hidden");
  $("#profileName").textContent=state.user.username;$("#memberName").textContent=state.user.username;
  $("#miniAvatar").textContent=initials(state.user.username);$("#profileAvatar").textContent=initials(state.user.username);
  const statusSelect=$("#statusSelect");if(statusSelect)statusSelect.value=state.user.status||"online";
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
    state.socket=io({auth:{token:state.token}});
    state.socket.on("message:new",m=>{if(!state.dmUser&&state.channel&&String(m.channel_id)===String(state.channel.id))appendMessage(m)});
    state.socket.on("connect_error",()=>toast("Соединение потеряно. Переподключаемся…"));
    state.socket.on("connect",()=>{if(state.channel)state.socket.emit("channel:join",state.channel.id)});
    state.socket.on("presence:list",d=>{(d.users||[]).forEach(u=>setFriendPresence(u.userId,u.status))});
    state.socket.on("presence:update",d=>setFriendPresence(d.userId,d.status));
    state.socket.on("typing:update",receiveTypingUpdate);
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
    state.socket.on("dm:new",m=>{if(state.dmUser&&String(m.sender_id)===String(state.dmUser.id))appendMessage(m)});
    state.socket.on("call:incoming",onIncomingCall);
    state.socket.on("call:ringing",({callId})=>{if(state.call)state.call.callId=callId});
    state.socket.on("call:accepted",onCallAccepted);
    state.socket.on("call:signal",onCallSignal);
    state.socket.on("call:rejected",()=>finishCall("Друг отклонил вызов",false));
    state.socket.on("call:ended",()=>finishCall("Звонок завершён",false));
    state.socket.on("call:error",d=>{toast(d.message||"Ошибка звонка");if(state.call&&!state.call.callId)finishCall("",false)});

  }catch(e){toast(e.message)}
}
function presenceText(status){return ({online:"В сети",idle:"Отошёл",dnd:"Не беспокоить",offline:"Не в сети",invisible:"Невидимый"})[status]||"Не в сети"}
function setFriendPresence(userId,status){
  const id=String(userId);state.friendPresence.set(id,status);
  const row=document.querySelector('#friendsList [data-user-id="'+id+'"]');
  const small=row?.querySelector(".friend-info small");if(small)small.textContent=presenceText(status);
}
function renderTypingIndicator(){
  const el=$("#typingIndicator");if(!el)return;
  const names=[...state.typingPeers.values()].map(x=>x.username).filter(Boolean);
  if(!names.length){el.classList.add("hidden");el.textContent="";return;}
  el.classList.remove("hidden");
  el.textContent=names.length===1?names[0]+" печатает…":names.length===2?names[0]+" и "+names[1]+" печатают…":"Несколько человек печатают…";
}
function receiveTypingUpdate(data){
  const isChannel=data.channelId!==undefined;
  if(isChannel){if(!state.channel||state.dmUser||String(state.channel.id)!==String(data.channelId))return;}
  else if(!state.dmUser||String(state.dmUser.id)!==String(data.fromUserId))return;
  const id=String(isChannel?data.userId:data.fromUserId);
  const previous=state.typingPeers.get(id);if(previous?.timer)clearTimeout(previous.timer);
  if(!data.typing){state.typingPeers.delete(id);renderTypingIndicator();return;}
  const timer=setTimeout(()=>{state.typingPeers.delete(id);renderTypingIndicator()},3500);
  state.typingPeers.set(id,{username:data.username||"Кто-то",timer});renderTypingIndicator();
}
function stopTyping(){
  if(state.typingTimeout)clearTimeout(state.typingTimeout);state.typingTimeout=null;
  if(state.typingActive&&state.socket?.connected){
    if(state.channel)state.socket.emit("typing:stop",{channelId:state.channel.id});
    else if(state.dmUser)state.socket.emit("typing:stop",{toUserId:state.dmUser.id});
  }
  state.typingActive=false;
}
function notifyTyping(){
  if(!state.channel&&!state.dmUser)return;
  if(!$("#messageInput").value.trim()){stopTyping();return;}
  if(!state.typingActive&&state.socket?.connected){
    if(state.channel)state.socket.emit("typing:start",{channelId:state.channel.id});
    else if(state.dmUser)state.socket.emit("typing:start",{toUserId:state.dmUser.id});
    state.typingActive=true;
  }
  if(state.typingTimeout)clearTimeout(state.typingTimeout);
  state.typingTimeout=setTimeout(stopTyping,1400);
}
$("#messageInput").addEventListener("input",notifyTyping);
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
  stopTyping();if(state.channel&&state.socket)state.socket.emit("channel:leave",state.channel.id);
  state.typingPeers.forEach(x=>clearTimeout(x.timer));state.typingPeers.clear();renderTypingIndicator();
  closeMobileSidebar();state.community=c;state.channel=null;$("#communityName").textContent=c.name;renderCommunities();
  const d=await api("/api/communities/"+c.id+"/channels");state.channels=d.channels;await loadVoiceRooms();$("#channelList").innerHTML="";
  state.channels.forEach(ch=>{
    const b=document.createElement("button");b.className="channel-item";b.innerHTML='<span>#</span><span></span>';
    b.lastChild.textContent=ch.name;b.onclick=()=>selectChannel(ch);$("#channelList").append(b);
  });
  if(state.channels.length)await selectChannel(state.channels[0]);else showWelcome();
}
function showMessageLoading(){
  const list=$("#messageList");
  list.innerHTML="";
  for(let i=0;i<5;i++){
    const row=document.createElement("div");row.className="message message-loading";
    row.innerHTML='<span class="zuno-skeleton" style="width:42px;height:42px;border-radius:50%;flex:0 0 42px"></span><span style="display:flex;flex:1;flex-direction:column;gap:9px;padding-top:5px"><span class="zuno-skeleton" style="width:132px;height:11px"></span><span class="zuno-skeleton" style="width:'+[62,84,48,72,56][i]+'%;height:10px"></span><span class="zuno-skeleton" style="width:'+[78,54,68,43,82][i]+'%;height:10px"></span></span>';
    list.append(row);
  }
}
async function selectChannel(ch){
  stopTyping();if(state.channel&&state.socket)state.socket.emit("channel:leave",state.channel.id);
  state.typingPeers.forEach(x=>clearTimeout(x.timer));state.typingPeers.clear();renderTypingIndicator();
  $("#startAudioCall").classList.add("hidden");$("#startVideoCall").classList.add("hidden");
  closeMobileSidebar();state.dmUser=null;state.friendsMode=false;state.channel=ch;state.replyTo=null;$("#friendsView").classList.add("hidden");$("#welcome").classList.add("hidden");$("#messageList").classList.remove("hidden");$("#messageForm").classList.remove("hidden");
  $("#channelTitle").textContent=ch.name;$("#messageInput").placeholder="Написать в #"+ch.name+"...";
  [...$("#channelList").children].forEach((el,i)=>el.classList.toggle("active",state.channels[i]?.id===ch.id));
  if(state.socket)state.socket.emit("channel:join",ch.id);
  const selectedChannelId=String(ch.id);
  showMessageLoading();
  try{
    const d=await api("/api/channels/"+ch.id+"/messages");
    if(!state.channel||String(state.channel.id)!==selectedChannelId)return;
    $("#messageList").innerHTML="";d.messages.forEach(appendMessage);
    $("#messageList").scrollTop=$("#messageList").scrollHeight;
  }catch(e){
    if(state.channel&&String(state.channel.id)===selectedChannelId){$("#messageList").innerHTML="";toast(e.message)}
  }
}
function showReactionPicker(messageId,actions){
  const existing=actions.querySelector(".message-emoji-picker");if(existing){existing.remove();return;}
  document.querySelectorAll(".message-emoji-picker").forEach(p=>p.remove());
  const picker=document.createElement("div");picker.className="message-emoji-picker";
  ["👍","❤️","😂","😮","😢","🔥","🎉","👏"].forEach(emoji=>{const b=document.createElement("button");b.type="button";b.textContent=emoji;b.title="Поставить "+emoji;b.onclick=()=>{toggleReaction(messageId,emoji);picker.remove()};picker.append(b)});
  actions.append(picker);
}
function renderMessageReactions(el,reactions=[]){
  let row=el.querySelector(".message-reactions");
  if(!row){row=document.createElement("div");row.className="message-reactions";el.querySelector(".message-body").append(row)}
  row.innerHTML="";
  reactions.forEach(r=>{
    const item=document.createElement("span");item.className="reaction-item";
    const b=document.createElement("button");b.type="button";b.className="reaction-chip"+(r.reacted?" reacted":"");
    b.textContent=r.emoji+" "+r.count;
    const names=(r.users||[]).map(u=>"@"+u.username);b.title=names.length?names.join(", "):"Поставить или убрать реакцию";
    b.setAttribute("aria-label",r.emoji+", "+r.count+" реакций"+(names.length?". Участники: "+names.join(", "):""));
    b.onclick=()=>toggleReaction(el.dataset.id,r.emoji);
    const people=document.createElement("button");people.type="button";people.className="reaction-people";people.textContent="👥";people.title="Кто поставил реакцию";
    people.onclick=()=>toast(names.length?names.join(", "):"Пока никто не отреагировал");
    item.append(b,people);row.append(item);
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
  const avatar=document.createElement("div");avatar.className="user-avatar";avatar.textContent=initials(m.user?.username||m.username||"Z");
  const body=document.createElement("div");body.className="message-body";
  const meta=document.createElement("div");meta.className="message-meta";
  const name=document.createElement("b");name.textContent=m.user?.username||m.username||"Участник";
  const time=document.createElement("time");time.textContent=new Date(m.created_at||Date.now()).toLocaleString("ru-RU",{hour:"2-digit",minute:"2-digit"});
  meta.append(name,time);
  if(m.edited_at){const edited=document.createElement("small");edited.className="message-edited";edited.textContent="изменено";meta.append(edited)}
  if(m.reply_to&&m.reply_content){const quote=document.createElement("div");quote.className="message-reply-preview";quote.textContent="↪ "+(m.reply_username||"Ответ")+" · "+m.reply_content;body.append(quote)}
  const p=document.createElement("p");p.textContent=m.content;body.append(meta,p);
  el.append(avatar,body);
  const own=String(m.user_id??m.sender_id)===String(state.user?.id);
  if(!state.dmUser){
    const actions=document.createElement("div");actions.className="message-actions";
    const reply=document.createElement("button");reply.type="button";reply.textContent="↩";reply.title="Ответить";reply.onclick=()=>{state.replyTo={id:m.id,username:m.user?.username||m.username||"Участник",content:m.content};$("#messageInput").placeholder="Ответ "+state.replyTo.username+"…";$("#messageInput").focus()};actions.append(reply);
    const react=document.createElement("button");react.type="button";react.textContent="☺";react.title="Добавить реакцию";react.onclick=()=>showReactionPicker(m.id,actions);actions.append(react);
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
$("#messageForm").onsubmit=async e=>{
  e.preventDefault();stopTyping();const content=$("#messageInput").value.trim();if(!content||(!state.channel&&!state.dmUser))return;$("#messageInput").value="";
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
    const card=document.createElement("div");card.className="voice-participant";card.dataset.voiceUser=m.self?"self":m.peerId;
    const av=document.createElement("span");av.className="user-avatar";av.textContent=initials(m.username||"Z");
    const name=document.createElement("small");name.textContent=(m.username||"Участник")+(m.self?" (ты)":"");
    card.append(av,name);wrap.append(card);
    if(state.voiceMeters.get(m.self?"self":m.peerId)?.speaking)card.classList.add("speaking");
  });
  $("#voiceRoomStatus").textContent="Участников: "+members.length;
  loadVoiceRooms();
}
function startVoiceMeterLoop(){
 if(state.voiceMeterFrame)return;
 const tick=()=>{state.voiceMeterFrame=null;for(const [id,meter] of state.voiceMeters){const samples=new Uint8Array(meter.analyser.fftSize);meter.analyser.getByteTimeDomainData(samples);let sum=0;for(let i=0;i<samples.length;i++){const v=(samples[i]-128)/128;sum+=v*v}const speaking=Math.sqrt(sum/samples.length)>0.035;if(speaking!==meter.speaking){meter.speaking=speaking;const card=document.querySelector('[data-voice-user="'+CSS.escape(id)+'"]');if(card)card.classList.toggle("speaking",speaking)}}if(state.voiceRoom&&state.voiceMeters.size)state.voiceMeterFrame=requestAnimationFrame(tick)};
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
      audio.srcObject=stream;audio.play().catch(()=>{});attachVoiceMeter(stream,peerId);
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


async function showFriends(){
  stopTyping();if(state.channel&&state.socket)state.socket.emit("channel:leave",state.channel.id);
  state.typingPeers.forEach(x=>clearTimeout(x.timer));state.typingPeers.clear();renderTypingIndicator();
  $("#startAudioCall").classList.add("hidden");$("#startVideoCall").classList.add("hidden");
  closeMobileSidebar();state.friendsMode=true;state.dmUser=null;state.channel=null;
  $("#welcome").classList.add("hidden");$("#messageList").classList.add("hidden");$("#messageForm").classList.add("hidden");
  $("#friendsView").classList.remove("hidden");$("#channelTitle").textContent="Друзья";
  $("#friendNotice").textContent="";
  try{
    const d=await api("/api/friends");
    $("#friendsList").innerHTML="";$("#incomingList").innerHTML="";
    if(!d.friends.length)$("#friendsList").innerHTML='<p class="empty-friends">Пока здесь пусто. Добавь друга по никнейму.</p>';
    d.friends.forEach(f=>{
      const row=document.createElement("button");row.className="friend-row";row.dataset.userId=String(f.id);
      const av=document.createElement("span");av.className="user-avatar";av.textContent=initials(f.username);
      const info=document.createElement("span");info.className="friend-info";const name=document.createElement("b");name.textContent=f.username;const status=document.createElement("small");status.textContent=presenceText(state.friendPresence.get(String(f.id))||f.status);info.append(name,status);
      const dm=document.createElement("span");dm.className="friend-dm";dm.textContent="Написать ↗";row.append(av,info,dm);row.onclick=()=>openDm(f);$("#friendsList").append(row);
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
  stopTyping();if(state.channel&&state.socket)state.socket.emit("channel:leave",state.channel.id);
  state.typingPeers.forEach(x=>clearTimeout(x.timer));state.typingPeers.clear();renderTypingIndicator();
  state.dmUser=friend;state.channel=null;state.friendsMode=false;
  $("#startAudioCall").classList.remove("hidden");$("#startVideoCall").classList.remove("hidden");
  $("#friendsView").classList.add("hidden");$("#welcome").classList.add("hidden");
  $("#messageList").classList.remove("hidden");$("#messageForm").classList.remove("hidden");
  $("#channelTitle").textContent=friend.username;$("#messageInput").placeholder="Написать "+friend.username+"...";
  $("#messageList").innerHTML="";
  try{const d=await api("/api/dms/"+friend.id);d.messages.forEach(m=>appendMessage({...m,user:{username:m.username}}))}
  catch(e){toast(e.message)}
}
$("#friendsButton").onclick=showFriends;
$("#settingsButton").onclick=openSettings;
$("#profileAvatar").onclick=openOwnProfile;$("#profileName").onclick=openOwnProfile;$("#miniAvatar").onclick=openOwnProfile;
$("#profileClose").onclick=closeOwnProfile;$("#profileBackdrop").onclick=e=>{if(e.target.id==="profileBackdrop")closeOwnProfile()};
$("#profileEdit").onclick=()=>{closeOwnProfile();openSettings()};
$("#settingsButtonSide").onclick=openSettings;
$("#searchButton").onclick=openSearch;
$("#mobileMenuButton").onclick=()=>{document.body.classList.add("mobile-sidebar-open");$("#mobileSidebarBackdrop").classList.remove("hidden")};
$("#mobileSidebarBackdrop").onclick=closeMobileSidebar;
$("#sendFriendRequest").onclick=async()=>{
  const username=$("#friendUsername").value.trim();if(!username)return;
  try{const d=await api("/api/friends/request",{method:"POST",body:JSON.stringify({username})});$("#friendUsername").value="";$("#friendNotice").textContent=d.message||"Готово";await showFriends()}
  catch(e){$("#friendNotice").textContent=e.message}
};


function showCallOverlay(){ $("#callOverlay").classList.remove("hidden"); }
function hideCallOverlay(){ $("#callOverlay").classList.add("hidden"); }
function onIncomingCall(data){
  if(state.call){state.socket.emit("call:reject",{callId:data.callId});return;}
  state.call={...data,incoming:true,accepted:false,pc:null,localStream:null,remoteStream:null,pendingIce:[]};
  $("#callTitle").textContent=data.from.username;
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
  if(c.mode==="video")$("#callCamera").classList.remove("hidden");
  return c.localStream;
}
function makePeerConnection(){
  const c=state.call;
  c.pc=new RTCPeerConnection({iceServers:[{urls:"stun:stun.l.google.com:19302"},{urls:"stun:stun1.l.google.com:19302"}]});
  c.localStream.getTracks().forEach(track=>c.pc.addTrack(track,c.localStream));
  c.pc.onicecandidate=e=>{if(e.candidate)state.socket.emit("call:signal",{callId:c.callId,payload:{candidate:e.candidate}})};
  c.pc.ontrack=e=>{
    c.remoteStream=e.streams[0];$("#remoteVideo").srcObject=c.remoteStream;$("#remoteAudio").srcObject=c.remoteStream;$("#callVideoStage").classList.add("has-remote");
    $("#callStatus").textContent="На связи";
  };
  c.pc.onconnectionstatechange=()=>{
    if(c.pc&&["failed","disconnected","closed"].includes(c.pc.connectionState)&&state.call)$("#callStatus").textContent="Соединение прервано";
  };
}
async function startCall(mode){
  if(!state.dmUser||!state.socket?.connected)return toast("Открой личный чат и дождись подключения");
  if(state.call)return toast("Ты уже участвуешь в звонке");
  if(!navigator.mediaDevices?.getUserMedia)return toast("Браузер не поддерживает звонки");
  state.call={peer:state.dmUser,mode,incoming:false,accepted:false,pc:null,localStream:null,remoteStream:null,pendingIce:[]};
  try{
    await prepareCallMedia();
    $("#callTitle").textContent=state.dmUser.username;$("#callStatus").textContent="Вызов...";
    $("#callAccept").classList.add("hidden");$("#callReject").classList.add("hidden");$("#callCamera").classList.toggle("hidden",mode!=="video");
    $("#callVideoStage").classList.toggle("audio-only",mode==="audio");showCallOverlay();
    state.socket.emit("call:invite",{toUserId:state.dmUser.id,mode});
  }catch(e){finishCall("",false);toast(e.message==="Permission denied"?"Разреши доступ к микрофону и камере":("Не удалось включить устройства: "+e.message))}
}
async function acceptCall(){
  const c=state.call;if(!c)return;
  try{
    await prepareCallMedia();makePeerConnection();c.accepted=true;
    $("#callAccept").classList.add("hidden");$("#callReject").classList.add("hidden");$("#callStatus").textContent="Подключаемся...";
    state.socket.emit("call:accept",{callId:c.callId});
  }catch(e){toast("Не удалось получить доступ к микрофону/камере");state.socket.emit("call:reject",{callId:c.callId});finishCall("",false)}
}
async function onCallAccepted(data){
  const c=state.call;if(!c||c.callId!==data.callId)return;
  c.accepted=true;
  if(!c.pc)makePeerConnection();
  if(data.role==="caller"){
    try{const offer=await c.pc.createOffer();await c.pc.setLocalDescription(offer);state.socket.emit("call:signal",{callId:c.callId,payload:{description:c.pc.localDescription}});$("#callStatus").textContent="Соединяем...";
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
  if(notify&&c.callId)state.socket?.emit("call:end",{callId:c.callId});
  if(c.localStream)c.localStream.getTracks().forEach(t=>t.stop());
  if(c.pc)c.pc.close();
  $("#localVideo").srcObject=null;$("#remoteVideo").srcObject=null;$("#remoteAudio").srcObject=null;$("#callVideoStage").classList.remove("has-remote");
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

$("#statusSelect")?.addEventListener("change",async()=>{
  const status=$("#statusSelect").value;
  try{
    const d=await api("/api/me/profile",{method:"PATCH",body:JSON.stringify({bio:state.user?.bio||"",custom_status:state.user?.custom_status||"",status})});
    state.user={...state.user,...d.user};toast("Статус: "+presenceText(status));
  }catch(e){toast(e.message);$("#statusSelect").value=state.user?.status||"online"}
});
function applyTheme(theme){
  const value=theme==="light"?"light":"dark";
  document.documentElement.dataset.theme=value;
  localStorage.setItem("zuno_theme",value);
}
async function openSettings(){
  const bio=prompt("О себе (до 190 символов):",state.user?.bio||"");
  if(bio===null)return;
  const custom_status=prompt("Пользовательский статус (до 64 символов):",state.user?.custom_status||"");
  if(custom_status===null)return;
  const status=prompt("Статус: online / idle / dnd / invisible",state.user?.status||"online");
  if(status===null)return;
  try{
    const d=await api("/api/me/profile",{method:"PATCH",body:JSON.stringify({bio,custom_status,status})});
    state.user={...state.user,...d.user};if($("#statusSelect"))$("#statusSelect").value=status;
    const light=confirm("Включить светлую тему? Нажми «Отмена», чтобы оставить тёмную.");
    const selected=light?"light":"dark";applyTheme(selected);
    await api("/api/me/preferences",{method:"PATCH",body:JSON.stringify({key:"theme",value:selected})});
    toast("Профиль и настройки сохранены");
  }catch(e){toast(e.message)}
}

function closeOwnProfile(){$("#profileBackdrop").classList.add("hidden")}
async function openOwnProfile(){
  try{
    const d=await api("/api/me");state.user={...state.user,...d.user};
    const p=d.user;$("#profileCardName").textContent=p.username||"Пользователь";
    $("#profileCardAvatar").textContent=initials(p.username||"Z");
    $("#profileCardStatus").textContent=({online:"В сети",idle:"Отошёл",dnd:"Не беспокоить",invisible:"Невидимый",offline:"Не в сети"})[p.status]||"В сети";
    $("#profileCardBio").textContent=p.bio||"Пока ничего не рассказал о себе.";
    $("#profileCardCustom").textContent=p.custom_status||"Статус не установлен";
    $("#profileCardSince").textContent=p.created_at?"В ZUNO с "+new Date(p.created_at).toLocaleDateString("ru-RU"):"";
    $("#profileBackdrop").classList.remove("hidden");
  }catch(e){toast(e.message)}
}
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
