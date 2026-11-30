const $ = s => document.querySelector(s);
const state = { token: localStorage.getItem("zuno_token"), user: null, communities: [], community: null, channels: [], channel: null, dmUser: null, friendsMode: false, socket: null, call: null, mode: "login", voiceRoom: null, voiceStream: null, voicePeers: new Map(), voiceScreenStream: null, voiceScreenSenders: new Map(), voiceMembers: [], voiceAudioContext: null, voiceMeters: new Map(), voiceMeterFrame: null };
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
  showChat();
  try{
    const d=await api("/api/communities");state.communities=d.communities;renderCommunities();
    if(state.communities.length)await selectCommunity(state.communities[0]);else showWelcome();
    if(state.socket)state.socket.disconnect();
    state.socket=io({auth:{token:state.token}});
    state.socket.on("message:new",m=>{if(!state.dmUser&&state.channel&&String(m.channel_id)===String(state.channel.id))appendMessage(m)});
    state.socket.on("dm:new",m=>{if(state.dmUser&&String(m.sender_id)===String(state.dmUser.id))appendMessage(m)});
    state.socket.on("call:incoming",onIncomingCall);
    state.socket.on("call:ringing",({callId})=>{if(state.call)state.call.callId=callId});
    state.socket.on("call:accepted",onCallAccepted);
    state.socket.on("call:signal",onCallSignal);
    state.socket.on("call:rejected",()=>finishCall("Друг отклонил вызов",false));
    state.socket.on("call:ended",()=>finishCall("Звонок завершён",false));
    state.socket.on("call:error",d=>{toast(d.message||"Ошибка звонка");if(state.call&&!state.call.callId)finishCall("",false)});
    state.socket.on("voice:members",onVoiceMembers);
    state.socket.on("voice:user-joined",onVoiceUserJoined);
    state.socket.on("voice:user-left",onVoiceUserLeft);
    state.socket.on("voice:signal",onVoiceSignal);
    state.socket.on("voice:error",d=>{toast(d.message||"Ошибка голосовой комнаты");if(state.voiceRoom&&!state.voiceMembers.length&&!state.voicePeers.size)leaveVoiceRoom()});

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
  closeMobileSidebar();state.community=c;state.channel=null;$("#communityName").textContent=c.name;renderCommunities();
  const d=await api("/api/communities/"+c.id+"/channels");state.channels=d.channels;await loadVoiceRooms();$("#channelList").innerHTML="";
  state.channels.forEach(ch=>{
    const b=document.createElement("button");b.className="channel-item";b.innerHTML='<span>#</span><span></span>';
    b.lastChild.textContent=ch.name;b.onclick=()=>selectChannel(ch);$("#channelList").append(b);
  });
  if(state.channels.length)await selectChannel(state.channels[0]);else showWelcome();
}
async function selectChannel(ch){
  $("#startAudioCall").classList.add("hidden");$("#startVideoCall").classList.add("hidden");
  closeMobileSidebar();state.dmUser=null;state.friendsMode=false;state.channel=ch;$("#friendsView").classList.add("hidden");$("#welcome").classList.add("hidden");$("#messageList").classList.remove("hidden");$("#messageForm").classList.remove("hidden");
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
  e.preventDefault();const content=$("#messageInput").value.trim();if(!content||(!state.channel&&!state.dmUser))return;$("#messageInput").value="";
  try{
    const url=state.dmUser?"/api/dms/"+state.dmUser.id:"/api/channels/"+state.channel.id+"/messages";
    const d=await api(url,{method:"POST",body:JSON.stringify({content})});appendMessage(d.message);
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
async function joinVoiceRoom(room){
  if(state.voiceRoom){if(state.voiceRoom.id===String(room.id)){$("#voiceOverlay").classList.remove("hidden");return}return toast("Сначала выйди из текущей голосовой комнаты")};
  if(!state.socket?.connected)return toast("Подключаемся к серверу. Попробуй ещё раз");
  if(!navigator.mediaDevices?.getUserMedia)return toast("Браузер не поддерживает голосовые комнаты");
  try{
    state.voiceStream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true},video:false});
    state.voiceRoom={id:String(room.id),name:room.name};state.voiceMembers=[];attachVoiceMeter(state.voiceStream,"self");
    $("#voiceRoomTitle").textContent=room.name;$("#voiceRoomStatus").textContent="Подключаемся…";
    $("#voiceOverlay").classList.remove("hidden");$("#voiceMute").classList.remove("muted");$("#voiceMute").textContent="🎙 Микрофон включён";
    state.socket.emit("voice:join",{roomId:room.id});await loadVoiceRooms();
  }catch(e){state.voiceStream?.getTracks().forEach(t=>t.stop());state.voiceStream=null;state.voiceRoom=null;toast("Разреши доступ к микрофону, чтобы войти в комнату")}
}
function renderVoiceMembers(){
  const wrap=$("#voiceParticipants");if(!wrap)return;wrap.innerHTML="";
  const members=[{socketId:state.socket?.id,userId:state.user?.id,username:state.user?.username,self:true},...state.voiceMembers];
  members.forEach(m=>{const card=document.createElement("div");card.className="voice-participant";card.dataset.voiceUser=m.self?"self":m.socketId;const av=document.createElement("span");av.className="user-avatar";av.textContent=initials(m.username||"Z");const name=document.createElement("small");name.textContent=(m.username||"Участник")+(m.self?" (ты)":"");card.append(av,name);wrap.append(card);if(state.voiceMeters.get(m.self?"self":m.socketId)?.speaking)card.classList.add("speaking")});
  $("#voiceRoomStatus").textContent="Участников: "+members.length;loadVoiceRooms();
}

function startVoiceMeterLoop(){
 if(state.voiceMeterFrame)return;
 const tick=()=>{state.voiceMeterFrame=null;for(const [id,meter] of state.voiceMeters){const samples=new Uint8Array(meter.analyser.fftSize);meter.analyser.getByteTimeDomainData(samples);let sum=0;for(let i=0;i<samples.length;i++){const v=(samples[i]-128)/128;sum+=v*v}const speaking=Math.sqrt(sum/samples.length)>0.035;if(speaking!==meter.speaking){meter.speaking=speaking;const card=document.querySelector('[data-voice-user="'+CSS.escape(id)+'"]');if(card)card.classList.toggle("speaking",speaking)}}if(state.voiceRoom&&state.voiceMeters.size)state.voiceMeterFrame=requestAnimationFrame(tick)};
 state.voiceMeterFrame=requestAnimationFrame(tick);
}
function attachVoiceMeter(stream,id){
 try{if(!state.voiceAudioContext)state.voiceAudioContext=new(window.AudioContext||window.webkitAudioContext)();if(state.voiceAudioContext.state==="suspended")state.voiceAudioContext.resume().catch(()=>{});const source=state.voiceAudioContext.createMediaStreamSource(stream);const analyser=state.voiceAudioContext.createAnalyser();analyser.fftSize=512;analyser.smoothingTimeConstant=.72;source.connect(analyser);state.voiceMeters.set(id,{source,analyser,speaking:false});startVoiceMeterLoop()}catch(e){console.warn("Voice activity meter unavailable",e)}
}
function onVoiceMembers(data){
  if(!state.voiceRoom||String(data.roomId)!==state.voiceRoom.id)return;
  state.voiceMembers=data.members||[];renderVoiceMembers();state.voiceMembers.forEach(m=>createVoiceOffer(m.socketId));
}
function onVoiceUserJoined(m){
  if(!state.voiceRoom)return;
  if(!state.voiceMembers.some(x=>x.socketId===m.socketId))state.voiceMembers.push(m);
  renderVoiceMembers();
}
function onVoiceUserLeft({socketId}){
  const pc=state.voicePeers.get(socketId);if(pc){pc.close();state.voicePeers.delete(socketId)}state.voiceScreenSenders.delete(socketId);document.getElementById("voice-screen-"+socketId)?.remove();
  state.voiceMembers=state.voiceMembers.filter(m=>m.socketId!==socketId);renderVoiceMembers();
}
function voicePeer(socketId){
  let pc=state.voicePeers.get(socketId);if(pc)return pc;
  pc=new RTCPeerConnection({iceServers:[{urls:"stun:stun.l.google.com:19302"},{urls:"stun:stun1.l.google.com:19302"}]});pc.pendingVoiceIce=[];
  state.voiceStream?.getTracks().forEach(t=>pc.addTrack(t,state.voiceStream));
  const screenTransceiver=pc.addTransceiver("video",{direction:"sendrecv"});
  state.voiceScreenSenders.set(socketId,screenTransceiver.sender);
  if(state.voiceScreenStream?.getVideoTracks()[0])screenTransceiver.sender.replaceTrack(state.voiceScreenStream.getVideoTracks()[0]).catch(e=>console.warn("Screen track attach failed",e));
  pc.onicecandidate=e=>{if(e.candidate)state.socket.emit("voice:signal",{toSocketId:socketId,payload:{candidate:e.candidate}})};
  pc.ontrack=e=>{
    if(e.track.kind==="video"){
      let tile=document.getElementById("voice-screen-"+socketId);
      if(!tile){
        tile=document.createElement("div");tile.id="voice-screen-"+socketId;tile.className="voice-screen-tile hidden";
        const video=document.createElement("video");video.autoplay=true;video.playsInline=true;
        const label=document.createElement("span");label.textContent="Экран участника";
        tile.append(video,label);$("#voiceScreenTiles").append(tile);
      }
      const video=tile.querySelector("video");
      if(video){video.srcObject=e.streams?.[0]||new MediaStream([e.track]);video.play().catch(()=>{});tile.classList.remove("hidden")}
      e.track.onmute=()=>tile?.classList.add("hidden");
      e.track.onunmute=()=>tile?.classList.remove("hidden");
      return;
    }
    let audio=document.getElementById("voice-audio-"+socketId);if(!audio){audio=document.createElement("audio");audio.id="voice-audio-"+socketId;audio.autoplay=true;audio.playsInline=true;document.body.append(audio)}audio.srcObject=e.streams[0];attachVoiceMeter(e.streams[0],socketId);audio.play().catch(()=>{})
  };
  pc.onconnectionstatechange=()=>{if(["failed","closed"].includes(pc.connectionState)){pc.close();state.voicePeers.delete(socketId)}};
  state.voicePeers.set(socketId,pc);return pc;
}
async function createVoiceOffer(socketId){
  try{const pc=voicePeer(socketId);const offer=await pc.createOffer();await pc.setLocalDescription(offer);state.socket.emit("voice:signal",{toSocketId:socketId,payload:{description:pc.localDescription}})}catch(e){console.warn("Voice offer failed",e)}
}
async function onVoiceSignal({fromSocketId,payload}){
  if(!state.voiceRoom)return;
  try{const pc=voicePeer(fromSocketId);if(payload.description){await pc.setRemoteDescription(payload.description);while(pc.pendingVoiceIce.length)await pc.addIceCandidate(pc.pendingVoiceIce.shift());if(payload.description.type==="offer"){const answer=await pc.createAnswer();await pc.setLocalDescription(answer);state.socket.emit("voice:signal",{toSocketId:fromSocketId,payload:{description:pc.localDescription}})}}else if(payload.candidate){if(pc.remoteDescription)await pc.addIceCandidate(payload.candidate);else pc.pendingVoiceIce.push(payload.candidate)}}catch(e){console.warn("Voice signaling failed",e)}
}
async function toggleVoiceScreenShare(){
  if(!state.voiceRoom)return;
  if(state.voiceScreenStream){stopVoiceScreenShare();return}
  if(!navigator.mediaDevices?.getDisplayMedia)return toast("Демонстрация экрана недоступна в этом браузере");
  try{
    const stream=await navigator.mediaDevices.getDisplayMedia({video:{frameRate:{ideal:15,max:30}},audio:false});
    const track=stream.getVideoTracks()[0];
    if(!track){stream.getTracks().forEach(t=>t.stop());return toast("Не удалось получить изображение экрана")}
    state.voiceScreenStream=stream;
    const selfTile=$("#voice-screen-self");selfTile.querySelector("video").srcObject=stream;selfTile.classList.remove("hidden");
    track.onended=()=>stopVoiceScreenShare();
    for(const [socketId,sender] of state.voiceScreenSenders){
      try{await sender.replaceTrack(track)}catch(e){console.warn("Could not share screen with",socketId,e)}
    }
    $("#voiceScreenShare").textContent="■ Остановить показ";
    $("#voiceScreenShare").classList.add("sharing");
    $("#voiceRoomStatus").textContent="Ты показываешь экран";
    toast("Демонстрация экрана включена");
  }catch(e){
    if(e.name!=="NotAllowedError")toast("Не удалось начать демонстрацию экрана");
  }
}
async function stopVoiceScreenShare(){
  const stream=state.voiceScreenStream;if(!stream)return;
  state.voiceScreenStream=null;
  for(const sender of state.voiceScreenSenders.values()){
    try{await sender.replaceTrack(null)}catch(e){console.warn("Could not stop screen track",e)}
  }
  stream.getTracks().forEach(t=>t.stop());
  const selfTile=$("#voice-screen-self");selfTile.querySelector("video").srcObject=null;selfTile.classList.add("hidden");
  $("#voiceScreenShare").textContent="▣ Показать экран";
  $("#voiceScreenShare").classList.remove("sharing");
  if(state.voiceRoom)$("#voiceRoomStatus").textContent="Участников: "+(state.voiceMembers.length+1);
}
function leaveVoiceRoom(){
  if(!state.voiceRoom)return;stopVoiceScreenShare();state.socket?.emit("voice:leave");
  state.voicePeers.forEach(pc=>pc.close());state.voicePeers.clear();state.voiceScreenSenders.clear();state.voiceMeters.forEach(m=>{try{m.source.disconnect()}catch{}});state.voiceMeters.clear();if(state.voiceMeterFrame)cancelAnimationFrame(state.voiceMeterFrame);state.voiceMeterFrame=null;if(state.voiceAudioContext){state.voiceAudioContext.close().catch(()=>{});state.voiceAudioContext=null};
  document.querySelectorAll('[id^="voice-audio-"]').forEach(a=>{a.srcObject=null;a.remove()});
  state.voiceStream?.getTracks().forEach(t=>t.stop());state.voiceStream=null;state.voiceRoom=null;state.voiceMembers=[];
  $("#voiceOverlay").classList.add("hidden");loadVoiceRooms();
}
$("#voiceLeave").onclick=leaveVoiceRoom;$("#voiceScreenShare").onclick=toggleVoiceScreenShare;
$("#voiceClose").onclick=()=>$("#voiceOverlay").classList.add("hidden");
$("#voiceMute").onclick=()=>{const t=state.voiceStream?.getAudioTracks()[0];if(!t)return;t.enabled=!t.enabled;$("#voiceMute").classList.toggle("muted",!t.enabled);$("#voiceMute").textContent=t.enabled?"🎙 Микрофон включён":"🔇 Микрофон выключен"};

async function showFriends(){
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
      const row=document.createElement("button");row.className="friend-row";
      const av=document.createElement("span");av.className="user-avatar";av.textContent=initials(f.username);
      const info=document.createElement("span");info.className="friend-info";const name=document.createElement("b");name.textContent=f.username;const status=document.createElement("small");status.textContent=f.status==="online"?"В сети":"Не в сети";info.append(name,status);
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
$("#logout").onclick=()=>{leaveVoiceRoom();localStorage.removeItem("zuno_token");state.token=null;state.user=null;location.reload()};
(async()=>{
  if(state.token){try{const d=await api("/api/me");state.user=d.user;await bootChat()}catch{localStorage.removeItem("zuno_token");state.token=null;showAuth()}}
  else showAuth();
})();
