// ══════════════════════════════════════════════════════════════════════════════
// FundsNest - Complete Application JS
// Fixes: messages, profile, my-startups/ideas (all items), video conferencing
// ══════════════════════════════════════════════════════════════════════════════
const API = window.FUNDSNEST_API
  || localStorage.getItem('fn_api')
  || ((location.port && location.port !== '5000') ? `${location.protocol}//${location.hostname}:5000` : '');
let currentUser = null, socket = null, chartInstances = {};
let activeChat = { roomId:null, partnerId:null, partnerName:null };
let activeContactStartup = null, activeScheduleWith = null, activeJoinStartup = null;
let currentRole = '';
const getUserRole = u => u ? (u.userType || u.type || '') : '';
// WebRTC
let activeVideoRoom=null, localStream=null, peerConn=null, incomingCallData=null;
let pitchTimerInterval=null, pitchTimeRemaining=300; // 5 mins
const ICE_SERVERS={iceServers:[{urls:['stun:stun.l.google.com:19302','stun:stun1.l.google.com:19302']}]};

// ── Utils ──────────────────────────────────────────────────────────────────────
const $ = id => document.getElementById(id);
const fmt = n => new Intl.NumberFormat('en-IN',{style:'currency',currency:'INR',maximumFractionDigits:0}).format(n||0);
const fmtN = n => new Intl.NumberFormat('en-IN').format(n||0);
const timeAgo = d => { const s=(Date.now()-new Date(d))/1000; if(s<60) return 'just now'; if(s<3600) return Math.floor(s/60)+'m ago'; if(s<86400) return Math.floor(s/3600)+'h ago'; return Math.floor(s/86400)+'d ago'; };
const riskCol = r => r==='Low'?'badge-green':r==='High'?'badge-red':'badge-yellow';
const recCol  = r => r==='Strong Buy'?'#7c3aed':r==='Buy'?'#10b981':r==='Hold'?'#f59e0b':'#ef4444';
const prioCol = p => p==='High'?'badge-red':p==='Medium'?'badge-blue':'badge-gray';
const statusCol = s => s==='new'?'badge-yellow':s==='interested'?'badge-green':'badge-gray';

function toast(msg, type='') {
  const t=document.createElement('div'); t.className=`toast ${type}`;
  t.innerHTML=(type==='success'?' ':type==='error'?' ':type==='warning'?' ':'')+msg;
  $('toastContainer').appendChild(t); setTimeout(()=>t.remove(),3500);
}

function api(path,method='GET',body=null) {
  const opts={method,headers:{'Content-Type':'application/json'}};
  const token=localStorage.getItem('fn_token');
  if(token) opts.headers['Authorization']=`Bearer ${token}`;
  if(body)  opts.body=JSON.stringify(body);
  return fetch(API+path,opts).then(r=>{
    const ct=r.headers.get('content-type')||'';
    if(ct.includes('application/json')) return r.json();
    return r.text().then(t=>({error:'Server error '+r.status+': '+(t.slice(0,120)||'unknown')}));
  }).catch(e=>({error:e.message}));
}

function destroyChart(id){ if(chartInstances[id]){chartInstances[id].destroy();delete chartInstances[id];} }
function makeChart(id,config){ destroyChart(id); const ctx=$(id); if(!ctx) return; chartInstances[id]=new Chart(ctx,config); return chartInstances[id]; }

// ── Auth ───────────────────────────────────────────────────────────────────────
function switchAuthTab(tab){
  $('loginForm').style.display=tab==='login'?'block':'none';
  $('signupForm').style.display=tab==='signup'?'block':'none';
  document.querySelectorAll('.tab').forEach((t,i)=>t.classList.toggle('active',(tab==='login'&&i===0)||(tab==='signup'&&i===1)));
}
function selectUserType(btn){ document.querySelectorAll('.user-type-btn').forEach(b=>b.classList.remove('active')); btn.classList.add('active'); }

async function doLogin(){
  const email=$('loginEmail').value.trim(), password=$('loginPassword').value;
  if(!email||!password) return toast('Fill all fields','warning');
  const res=await api('/api/auth/login','POST',{email,password});
  if(res.error) return toast(res.error,'error');
  handleAuth(res);
}

async function doSignup(){
  const name=$('signupName').value.trim(), email=$('signupEmail').value.trim(), password=$('signupPassword').value;
  const userType=document.querySelector('.user-type-btn.active')?.dataset.type||'student';
  if(!name||!email||!password) return toast('Fill all fields','warning');
  const res=await api('/api/auth/signup','POST',{name,email,password,userType});
  if(res.error) return toast(res.error,'error');
  handleAuth(res);
}

function handleAuth(res){
  localStorage.setItem('fn_token',res.token); currentUser=res.user;
  initSocket(); loadDashboard(getUserRole(currentUser));
}

function logout(){
  localStorage.removeItem('fn_token'); currentUser=null;
  if(socket) socket.disconnect(); showPage('authPage');
}

async function checkSession(){
  const token=localStorage.getItem('fn_token'); if(!token) return;
  const res=await api('/api/auth/me');
  if(res && res._id){ currentUser=res; initSocket(); loadDashboard(getUserRole(currentUser)); }
  else {
    // Clear stale/invalid token to avoid repeated 401s + broken actions (post idea, messages, etc.)
    localStorage.removeItem('fn_token');
  }
}

function showPage(id){ document.querySelectorAll('.page').forEach(p=>p.classList.remove('active')); $(id).classList.add('active'); }

function loadDashboard(type){
  currentRole=type;
  if(type==='student')  { showPage('studentPage');  $('studentUserName').textContent=currentUser.name;  renderSection('student','overview'); }
  if(type==='startup')  { showPage('startupPage');  $('startupUserName').textContent=currentUser.name;  renderSection('startup','overview'); }
  if(type==='investor') { showPage('investorPage'); $('investorUserName').textContent=currentUser.name; renderSection('investor','overview'); }
  loadNotifs(type);
}

// ── Socket & Video ─────────────────────────────────────────────────────────────
function initSocket(){
  socket=io();
  socket.emit('register',currentUser._id);
  socket.on('notification',n=>{ toast(n.title); loadNotifs(currentRole); });
  socket.on('receive_message',msg=>{ 
    if(msg.roomId===activeChat.roomId) appendMsg(msg); 
    if(msg.roomId===activeVideoRoom) appendMeetingMsg(msg);
  });
  socket.on('startup_created',()=>{});
  // Video signaling
  socket.on('incoming_video_call',data=>{ 
      incomingCallData=data; 
      $('incomingCallerName').textContent=data.callerInfo?.name||'Someone'; 
      $('incomingCallBanner').classList.remove('hidden');
      // Prepare receiver UI
      $('meetingPartnerName').textContent = data.callerInfo?.name || 'Partner';
      $('meetingPartnerContext').textContent = data.callerInfo?.university || 'FundsNest Fellow';
  });
  socket.on('video_call_accepted',data=>{ 
      startWebRTC(true,data.roomId); 
      $('videoCallInfo').textContent='SECURE LINK ACTIVE'; 
  });
  socket.on('video_call_rejected',()=>{ toast('Call declined','warning'); endVideoCall(); });
  socket.on('video_call_ended',()=>{ endVideoCall(); });
  socket.on('webrtc_offer',async data=>{ if(!peerConn) await setupPeer(data.roomId); await peerConn.setRemoteDescription(data.offer); const ans=await peerConn.createAnswer(); await peerConn.setLocalDescription(ans); socket.emit('webrtc_answer',{roomId:data.roomId,answer:ans}); });
  socket.on('webrtc_answer',async data=>{ if(peerConn) await peerConn.setRemoteDescription(data.answer); });
  socket.on('webrtc_ice',async data=>{ try{ if(peerConn) await peerConn.addIceCandidate(data.candidate); }catch(e){} });
}

async function startVideoCall(){
  if(!activeChat.partnerId) return;
  const roomId = activeChat.roomId || [currentUser._id,activeChat.partnerId].sort().join('_vid_');
  activeVideoRoom=roomId; socket.emit('join_room',roomId);
  
  // Pass academic context
  socket.emit('video_call_invite',{
    toUserId:activeChat.partnerId,
    roomId,
    callerInfo:{
      name:currentUser.name,
      id:currentUser._id,
      university: currentUser.university || 'FundsNest Fellow'
    }
  });
  
  // UI Preparation
  const spinner = $('connectionSpinner');
  if(spinner) spinner.style.display = 'flex';
  $('meetingPartnerName').textContent = activeChat.partnerName;
  $('meetingPartnerContext').textContent = 'Establishing Secure Link...';
  $('videoCallOverlay').classList.remove('hidden');
  // Default to the normal video view when a call starts.
  const tabBtn = document.querySelector('#videoCallOverlay .form-tab[onclick*="video"]');
  switchMeetingTab('video', tabBtn);
  
  try{ localStream=await navigator.mediaDevices.getUserMedia({video:true,audio:true}); $('localVideo').srcObject=localStream; await startWebRTC(true,roomId); }
  catch(e){ toast('Camera/mic access denied. Please allow access.','error'); endVideoCall(); }
}

async function acceptVideoCall(){
  $('incomingCallBanner').classList.add('hidden');
  if(!incomingCallData) return;
  activeVideoRoom=incomingCallData.roomId; socket.emit('join_room',activeVideoRoom);
  socket.emit('video_call_accept',{roomId:activeVideoRoom,toUserId:incomingCallData.callerInfo?.id});
  
  // UI Update
  $('meetingPartnerName').textContent = incomingCallData.callerInfo?.name || 'Partner';
  $('meetingPartnerAvatar').textContent = (incomingCallData.callerInfo?.name || 'P').charAt(0);
  $('videoCallInfo').textContent='Connecting...';
  
  $('videoCallOverlay').classList.remove('hidden');
  const tabBtn = document.querySelector('#videoCallOverlay .form-tab[onclick*="video"]');
  switchMeetingTab('video', tabBtn);
  try{ localStream=await navigator.mediaDevices.getUserMedia({video:true,audio:true}); $('localVideo').srcObject=localStream; await setupPeer(activeVideoRoom); }
  catch(e){ toast('Camera/mic access denied','error'); endVideoCall(); }
}

function switchMeetingTab(section, btn){
    document.querySelectorAll('#videoCallOverlay .form-tab').forEach(t=>t.classList.remove('active'));
    if(btn) btn.classList.add('active');
    
    // In this new layout, we don't move the video anymore, 
    // we just toggle the overlays and the sidebar.
    const timerOverlay = $('pitchTimerOverlay');
    
    if(section === 'pitch'){
        if(timerOverlay) timerOverlay.style.display = 'block';
        startPitchTimer();
    } else {
        if(timerOverlay) timerOverlay.style.display = 'none';
        pausePitchTimer();
    }

    // Pitch mode still shows video (plus timer overlay). Chat mode can take the full panel.
    const showVideo = (section === 'video' || section === 'pitch');
    const videoEl = $('meetingScreenVideo');
    if(videoEl) videoEl.style.display = showVideo ? 'flex' : 'none';
    const chatEl = $('meetingScreenChat');
    if(chatEl) chatEl.style.display = 'flex';
    
    if(section === 'chat') {
        if(chatEl) chatEl.style.width = '100%';
    } else {
        if(chatEl) chatEl.style.width = '320px';
    }
}

function startPitchTimer(){
    if(pitchTimerInterval) return;
    pitchTimerInterval = setInterval(() => {
        pitchTimeRemaining--;
        updateTimerDisplay();
        if(pitchTimeRemaining <= 0){
            clearInterval(pitchTimerInterval);
            pitchTimerInterval = null;
            toast('Pitch time ended!','warning');
        }
    }, 1000);
}

function pausePitchTimer(){
    if(!pitchTimerInterval) return;
    clearInterval(pitchTimerInterval);
    pitchTimerInterval = null;
}

function resetPitchTimer(){
    clearInterval(pitchTimerInterval);
    pitchTimerInterval = null;
    pitchTimeRemaining = 300;
    updateTimerDisplay();
}

function updateTimerDisplay(){
    const mins = Math.floor(pitchTimeRemaining / 60);
    const secs = pitchTimeRemaining % 60;
    const display = `${mins.toString().padStart(2,'0')}:${secs.toString().padStart(2,'0')}`;
    const el = $('pitchTimerDisplay');
    if(el) {
        el.textContent = display;
        if(pitchTimeRemaining <= 60) {
            el.classList.add('warning-pulse');
            el.classList.add('animate-pulse'); // Add pulsing effect
            el.style.color = '#ef4444';
        } else {
            el.classList.remove('warning-pulse');
            el.classList.remove('animate-pulse');
            el.style.color = '#fff';
        }
    }
}

async function sendMeetingMsg(){
    const content = $('meetingChatInput')?.value.trim();
    if(!content || !activeVideoRoom) return;
    socket.emit('send_message', {roomId: activeVideoRoom, senderId: currentUser._id, senderName: currentUser.name, content});
    $('meetingChatInput').value = '';
}

function appendMeetingMsg(msg){
  const box = $('meetingChatMessages'); if(!box) return;
  const isMe = msg.senderId === currentUser._id;
  if(box.querySelector('div[style*="text-align:center"]')) box.innerHTML=''; // Clear "No messages"
  const div = document.createElement('div');
  div.style.marginBottom = '12px';
  div.style.textAlign = isMe ? 'right' : 'left';
  div.innerHTML = `
    <div style="font-size:.7rem; color:#6b7280; margin-bottom:2px">${msg.senderName}</div>
    <div style="display:inline-block; background:${isMe?'var(--primary)':'#f3f4f6'}; color:${isMe?'white':'inherit'}; padding:8px 12px; border-radius:12px; font-size:.85rem; max-width:85%">
        ${msg.content}
    </div>`;
  box.appendChild(div);
  box.scrollTop = box.scrollHeight;
}

function rejectVideoCall(){
  $('incomingCallBanner').classList.add('hidden');
  if(incomingCallData) socket.emit('video_call_reject',{roomId:incomingCallData.roomId,toUserId:incomingCallData.callerInfo?.id});
  incomingCallData=null;
}

async function startWebRTC(isInitiator,roomId){
  await setupPeer(roomId);
  if(isInitiator){ const offer=await peerConn.createOffer(); await peerConn.setLocalDescription(offer); socket.emit('webrtc_offer',{roomId,offer}); }
}

async function setupPeer(roomId){
  if(peerConn) peerConn.close();
  peerConn=new RTCPeerConnection(ICE_SERVERS);
  if(localStream) localStream.getTracks().forEach(t=>peerConn.addTrack(t,localStream));
  peerConn.onicecandidate=e=>{ if(e.candidate) socket.emit('webrtc_ice',{roomId,candidate:e.candidate}); };
  peerConn.ontrack=e=>{
    const remote = $('remoteVideo');
    if(remote) remote.srcObject=e.streams[0];
    // Hide spinner once media arrives
    const spinner = $('connectionSpinner');
    if(spinner) spinner.style.display = 'none';
    $('videoCallInfo').textContent='SECURE LINK ACTIVE';
  };
}

function endVideoCall(){
  if(peerConn){ peerConn.close(); peerConn=null; }
  if(localStream){ localStream.getTracks().forEach(t=>t.stop()); localStream=null; }
  $('localVideo').srcObject=null; $('remoteVideo').srcObject=null;
  if(activeVideoRoom){ socket.emit('video_call_end',{roomId:activeVideoRoom}); activeVideoRoom=null; }
  $('videoCallOverlay').classList.add('hidden');
}

function toggleMic(){ if(localStream){ const t=localStream.getAudioTracks()[0]; if(t){t.enabled=!t.enabled; $('toggleMicBtn').textContent=t.enabled?'🎤':'🔇';} } }
function toggleCam(){ if(localStream){ const t=localStream.getVideoTracks()[0]; if(t){t.enabled=!t.enabled; $('toggleCamBtn').textContent=t.enabled?'📷':'📵';} } }
function toggleFullscreen(){ if(!document.fullscreenElement) $('videoCallOverlay').requestFullscreen(); else document.exitFullscreen(); }

// ── Notifications ──────────────────────────────────────────────────────────────
async function loadNotifs(role){
  if(!currentUser) return;
  const res=await api(`/api/notifications/${currentUser._id}`);
  const notifs=res.notifications||[], unread=res.unreadCount||0;
  const badge=$(`${role}NotifBadge`), panel=$(`${role}NotifPanel`);
  if(!badge||!panel) return;
  badge.textContent=unread; badge.style.display=unread>0?'block':'none';
  panel.innerHTML=`<div style="padding:10px 14px;border-bottom:1px solid #f3f4f6;display:flex;justify-content:space-between;align-items:center"><b style="font-size:.85rem">Notifications</b>${unread>0?`<button class="btn btn-sm btn-outline" onclick="markAllRead('${role}')" style="font-size:.72rem;padding:3px 8px">Mark all read</button>`:''}</div>`
    +(notifs.length?notifs.map(n=>`<div class="notif-item ${n.isRead?'':'unread'}" onclick="openNotif('${n._id}','${role}',${JSON.stringify(n).replace(/"/g,'&quot;')})"><div class="notif-title">${n.title}</div><div class="notif-msg">${n.message}</div><div class="notif-time">${timeAgo(n.createdAt)}</div></div>`).join('')
    :'<div style="padding:20px;text-align:center;color:#6b7280;font-size:.85rem">No notifications</div>');
}

function toggleNotif(role){ const p=$(`${role}NotifPanel`); p.style.display=p.style.display==='none'?'block':'none'; }

async function markAllRead(role){
  await api('/api/notifications/read-all','PUT'); loadNotifs(role);
}

async function openNotif(nid,role,notif){
  await api(`/api/notifications/${nid}/read`,'PUT');
  $(`${role}NotifPanel`).style.display='none'; loadNotifs(role);
  if(notif.type==='investment_request'){
    // Prefer showing the pitch builder details (when present), then allow opening the startup profile.
    if(role==='investor'){
      const reqId = notif.meta?.requestId;
      if(reqId){
        try{
          const res = await api('/api/investor/requests');
          const req = (res.requests||[]).find(r=>r._id===reqId);
          if(req){
            // Show BOTH: the startup analysis + the pitch builder request in the same view.
            openDetail(req.startupId, 'investor', req);
            return;
          }
        }catch(e){}
      }
      if(notif.meta?.pitchDetails || notif.meta?.communication || notif.meta?.message || notif.meta?.fundingGoal!=null){
        openPitchModal({
          _id: reqId || nid,
          startupId: notif.meta?.startupId,
          startupName: notif.meta?.startupName || '',
          senderId: notif.meta?.senderId,
          message: notif.meta?.message || notif.message,
          fundingGoal: notif.meta?.fundingGoal,
          pitchDetails: notif.meta?.pitchDetails || {},
          communication: notif.meta?.communication || {},
          createdAt: notif.createdAt
        });
        return;
      }
    }
    if(notif.meta?.startupId){
      const s=await api(`/api/startups/${notif.meta.startupId}`);
      openDetail(s,role);
    }
  }
  else if(notif.type==='call' && notif.meta?.partnerId){
    sNav(role, 'messages', document.querySelector(`#${role}Page [onclick*="messages"]`));
    setTimeout(() => openConversation(notif.meta.partnerId + '_room', notif.meta.partnerId, notif.meta.partnerName, '', 'User'), 500);
  }
}

document.addEventListener('click',e=>{ ['student','startup','investor'].forEach(r=>{ const p=$(`${r}NotifPanel`); if(p&&!p.contains(e.target)&&!e.target.closest('.notif-btn')) p.style.display='none'; }); });

// ── Navigation ─────────────────────────────────────────────────────────────────
function sNav(portal,section,btn){
  document.querySelectorAll(`#${portal}Page .sidebar-item`).forEach(b=>b.classList.remove('active'));
  btn.classList.add('active'); renderSection(portal,section);
}

async function renderSection(portal,section){
  const el=$(portal+'-main'); if(!el) return;
  el.innerHTML='<div style="text-align:center;padding:40px;color:#6b7280">Loading...</div>';
  try{
    if(portal==='student'){
      if(section==='overview') await renderStudentOverview(el);
      else if(section==='startups') await renderBrowseStartups(el,'student');
      else if(section==='ideas') await renderBrowseIdeas(el);
      else if(section==='myideas') await renderMyIdeas(el);
      else if(section==='messages') await renderMessages(el);
      else if(section==='profile') await renderProfile(el);
    } else if(portal==='startup'){
      if(section==='overview') await renderStartupOverview(el);
      else if(section==='browse') await renderBrowseStartups(el,'startup');
      else if(section==='ideas') await renderBrowseIdeas(el);
      else if(section==='myideas') await renderMyIdeas(el);
      else if(section==='investors') await renderFindInvestors(el);
      else if(section==='analysis') await renderStartupAnalysis(el);
      else if(section==='messages') await renderMessages(el);
      else if(section==='profile') {
        const res = await api(`/api/startups?userId=${currentUser._id}&limit=1`);
        const s = res.startups?.[0];
        if(s) await renderStartupProfile(el, s, false);
        else el.innerHTML = `<div class="card" style="text-align:center;padding:48px"><div style="font-size:3rem;margin-bottom:12px">🚀</div><div style="font-size:1.2rem;font-weight:700;margin-bottom:8px">Create Your Startup Profile</div><p style="color:#6b7280;margin-bottom:20px">Register your startup to access the dashboard and investor metrics.</p><button class="btn btn-primary" onclick="openM('addStartupModal')">Register Now →</button></div>`;
      }
    } else if(portal==='investor'){
      if(section==='overview') await renderInvestorOverview(el);
      else if(section==='startups') await renderBrowseStartups(el,'investor');
      else if(section==='requests') await renderInvestorRequests(el);
      else if(section==='mlinsights') await renderMLInsights(el);
      else if(section==='messages') await renderMessages(el);
      else if(section==='profile') await renderProfile(el);
    }
  } catch(e){ el.innerHTML=`<div class="card" style="color:red">Error: ${e.message}</div>`; }
}

// ══════════════════════════════════════════════════════════════════════════════
// STUDENT SECTIONS
// ══════════════════════════════════════════════════════════════════════════════
async function renderStudentOverview(el){
  const [ss,ii]=await Promise.all([api('/api/startups?limit=3'),api('/api/ideas?limit=3')]);
  el.innerHTML=`
    <div class="stats-grid">
      <div class="stat-card"><div class="stat-value" style="color:var(--primary)">${ss.pagination?.total||0}</div><div class="stat-label">Total Startups</div></div>
      <div class="stat-card"><div class="stat-value" style="color:var(--secondary)">${ii.total||0}</div><div class="stat-label">Student Ideas</div></div>
      <div class="stat-card"><div class="stat-value" style="color:var(--success)">Live</div><div class="stat-label">Platform</div></div>
    </div>
    <div class="section-header"><div class="section-title">Latest Startups</div><button class="btn btn-outline btn-sm" onclick="sNav('student','startups',document.querySelector('#studentPage .sidebar-item:nth-child(2))'))">View All</button></div>
    <div class="card-grid">${(ss.startups||[]).map(s=>startupCardHTML(s,'student')).join('')}</div>
    <div class="section-header" style="margin-top:22px"><div class="section-title">Latest Ideas</div><button class="btn btn-primary btn-sm" onclick="openM('addIdeaModal')">+ Post Idea</button></div>
    <div class="card-grid">${(ii.ideas||[]).map(i=>ideaCardHTML(i,'student')).join('')}</div>`;
}

// ── FIX: My Ideas shows ALL user's ideas ──────────────────────────────────────
async function renderMyIdeas(el){
  // Fetch with userId filter to get ALL ideas by this user
  const res=await api(`/api/ideas?userId=${currentUser._id}&limit=50`);
  const mine=res.ideas||[];
  el.innerHTML=`
    <div class="section-header"><div class="section-title">My Ideas (${mine.length})</div><button class="btn btn-primary btn-sm" onclick="openM('addIdeaModal')">+ Post Idea</button></div>
    ${mine.length?`<div class="card-grid">${mine.map(i=>ideaCardHTML(i,'student',true)).join('')}</div>`
    :'<div class="card" style="text-align:center;padding:40px;color:#6b7280"><div style="font-size:2.5rem;margin-bottom:12px">💡</div><p>No ideas yet.</p><button class="btn btn-primary" style="margin-top:12px" onclick="openM(\'addIdeaModal\')">Post Your First Idea</button></div>'}`;
}

async function renderBrowseIdeas(el){
  const res=await api('/api/ideas?limit=100');
  el.innerHTML=`
    <div class="section-header"><div class="section-title">💡 Browse Ideas</div><button class="btn btn-primary btn-sm" onclick="openM('addIdeaModal')">+ Post Idea</button></div>
    <div class="search-bar"><input class="search-input" id="ideaSearch" placeholder="Search ideas..." oninput="filterGrid('idea-grid',this.value)"></div>
    <div class="card-grid" id="idea-grid">${(res.ideas||[]).map(i=>ideaCardHTML(i,'student')).join('')}</div>`;
}
function openM(id){
  const el = document.getElementById(id);
  if(!el) return;
  el.classList.remove('hidden');
  el.style.display = 'flex';
}

function closeM(id){
  const el = document.getElementById(id);
  if(!el) return;
  el.classList.add('hidden');
  el.style.display = '';
}

// ══════════════════════════════════════════════════════════════════════════════
// STARTUP SECTIONS
// ══════════════════════════════════════════════════════════════════════════════
async function renderStartupOverview(el){
  // FIX: Get ALL startups belonging to this user
  const res=await api(`/api/startups?userId=${currentUser._id}&limit=50`);
  const mine=res.startups||[];
  const reqs=await api('/api/students/requests');

  if(!mine.length){
    el.innerHTML=`<div class="card" style="text-align:center;padding:48px"><div style="font-size:3rem;margin-bottom:12px">🚀</div><div style="font-size:1.2rem;font-weight:700;margin-bottom:8px">Register Your Startup</div><p style="color:#6b7280;margin-bottom:20px">Get AI-powered analysis and connect with investors.</p><button class="btn btn-primary" onclick="openM('addStartupModal')">Register Now →</button></div>`;
    return;
  }

  el.innerHTML=`
    <div class="section-header"><div class="section-title">My Startups (${mine.length})</div><button class="btn btn-primary btn-sm" onclick="openM('addStartupModal')">+ New Startup</button></div>
    <div class="card-grid">${mine.map(s=>myStartupCardHTML(s)).join('')}</div>
    <div id="startupUpcomingCalls"></div>
    <div class="section-header" style="margin-top:22px"><div class="section-title">Join Requests (${(reqs.requests||[]).length})</div></div>
    ${(reqs.requests||[]).length?`<div class="card">${(reqs.requests||[]).map(r=>`<div class="metric-row"><div><div style="font-weight:600">${r.role||'Team Member'}</div><div style="font-size:.8rem;color:#6b7280">${r.message?.slice(0,70)||''}</div></div><span class="badge ${r.status==='pending'?'badge-yellow':'badge-green'}">${r.status}</span></div>`).join('')}</div>`
    :'<div class="card" style="text-align:center;color:#6b7280;padding:18px">No join requests yet</div>'}`;
    renderUpcomingCalls('startupUpcomingCalls');
}

async function renderStartupProfile(el, s, editable=false) {
    const dis = editable ? '' : 'disabled';
    el.innerHTML = `
        <div class="profile-header-card">
            <div style="position: absolute; top: 20px; right: 20px; display:flex; gap:10px">
                ${editable ? `<button class="btn btn-sm" style="background:rgba(255,255,255,0.2); color:#fff; border:none" onclick="renderStartupProfile($('${el.id}'), JSON.parse('${JSON.stringify(s).replace(/'/g,"\\'")}') , false)">Cancel</button>` : ''}
                <button class="btn btn-sm btn-white" style="background:#fff; color:var(--primary); border:none; font-weight:700" onclick="toggleStartupEdit('${s._id}', ${!editable})">
                    ${editable ? '✓ Editing Mode' : '✎ Edit Profile'}
                </button>
            </div>
            <div style="display:flex; align-items:center; gap:20px">
                <div class="profile-icon-box">🏢</div>
                <div>
                    <div style="font-size:2rem; font-weight:800; margin-bottom:5px">${s.name}</div>
                    <div style="font-size:0.9rem; opacity:0.8; font-weight:600">${s.industry} • ${s.stage} Stage</div>
                </div>
            </div>
        </div>

        <div class="kpi-bar">
            <div class="kpi-card kpi-valuation">
                <span class="kpi-icon">💎</span>
                <span class="kpi-label">Valuation</span>
                <div class="kpi-value">₹${fmtN(s.valuation || 0)}</div>
            </div>
            <div class="kpi-card kpi-revenue">
                <span class="kpi-icon">📈</span>
                <span class="kpi-label">Revenue</span>
                <div class="kpi-value">₹${fmtN(s.revenue || 0)}</div>
            </div>
            <div class="kpi-card kpi-customers">
                <span class="kpi-icon">👥</span>
                <span class="kpi-label">Customers</span>
                <div class="kpi-value">${s.customers || 0}</div>
            </div>
            <div class="kpi-card kpi-growth">
                <span class="kpi-icon">🚀</span>
                <span class="kpi-label">Growth Rate</span>
                <div class="kpi-value">+${s.growthRate || 0}%</div>
            </div>
        </div>

        <div class="card" style="margin-bottom:24px; pointer-events: ${editable ? 'auto' : 'none'}; opacity: ${editable ? '1' : '0.92'}">
            <div class="profile-section-title">Company Information</div>
            <div class="form-grid-2">
                <div class="form-group"><label class="form-label">Company Name</label><input class="form-control" id="spName" value="${s.name}" ${dis}></div>
                <div class="form-group"><label class="form-label">Tagline</label><input class="form-control" id="spTagline" value="${s.tagline || ''}" placeholder="One-line pitch" ${dis}></div>
            </div>
            <div class="form-grid-2">
                <div class="form-group">
                    <label class="form-label">Industry</label>
                    <select class="form-control" id="spIndustry" ${dis}>
                        <option ${s.industry==='FinTech'?'selected':''}>FinTech</option>
                        <option ${s.industry==='HealthTech'?'selected':''}>HealthTech</option>
                        <option ${s.industry==='SaaS'?'selected':''}>SaaS</option>
                        <option ${s.industry==='EdTech'?'selected':''}>EdTech</option>
                        <option ${s.industry==='E-commerce'?'selected':''}>E-commerce</option>
                        <option ${s.industry==='AI/ML'?'selected':''}>AI/ML</option>
                    </select>
                </div>
                <div class="form-group">
                    <label class="form-label">Funding Stage</label>
                    <select class="form-control" id="spStage" ${dis}>
                        <option ${s.stage==='Pre-Seed'?'selected':''}>Pre-Seed</option>
                        <option ${s.stage==='Seed'?'selected':''}>Seed</option>
                        <option ${s.stage==='Series A'?'selected':''}>Series A</option>
                        <option ${s.stage==='Series B'?'selected':''}>Series B</option>
                        <option ${s.stage==='Series C'?'selected':''}>Series C</option>
                    </select>
                </div>
            </div>
            <div class="form-grid-2">
                <div class="form-group"><label class="form-label">Location</label><input class="form-control" id="spLocation" value="${s.location || ''}" placeholder="Chennai, Tamil Nadu" ${dis}></div>
                <div class="form-group"><label class="form-label">Founded</label><input class="form-control" id="spFounded" value="${s.founded || ''}" placeholder="YYYY" ${dis}></div>
            </div>
            <div class="form-grid-2">
                <div class="form-group"><label class="form-label">Team Size</label><input class="form-control" type="number" id="spTeamSize" value="${s.teamSize || 3}" ${dis}></div>
                <div class="form-group"><label class="form-label">Website</label><input class="form-control" id="spWebsite" value="${s.website || ''}" placeholder="https://..." ${dis}></div>
            </div>
            <div class="form-grid-2">
                <div class="form-group"><label class="form-label">Valuation (₹)</label><input class="form-control" type="number" id="spValuation" value="${s.valuation || 0}" ${dis}></div>
                <div class="form-group"><label class="form-label">Revenue (₹)</label><input class="form-control" type="number" id="spRevenue" value="${s.revenue || 0}" ${dis}></div>
            </div>
            <div class="form-grid-2">
                <div class="form-group"><label class="form-label">Customers</label><input class="form-control" type="number" id="spCustomers" value="${s.customers || 0}" ${dis}></div>
                <div class="form-group"><label class="form-label">Growth Rate (%)</label><input class="form-control" type="number" id="spGrowthRate" value="${s.growthRate || 0}" ${dis}></div>
            </div>

            <div class="profile-section-title">Company Description</div>
            <div class="form-group"><textarea class="form-control" id="spDesc" rows="4" ${dis}>${s.description}</textarea></div>

            <div class="form-grid-2">
                <div>
                    <div class="profile-section-title">Business Model</div>
                    <div class="form-group"><textarea class="form-control" id="spBizModel" rows="3" placeholder="Describe how you make money..." ${dis}>${s.businessModel || ''}</textarea></div>
                </div>
                <div>
                    <div class="profile-section-title">Target Market</div>
                    <div class="form-group"><textarea class="form-control" id="spTargetMarket" rows="3" placeholder="Who are your ideal customers?" ${dis}>${s.targetMarket || ''}</textarea></div>
                </div>
            </div>

            <div class="profile-section-title">Leadership Team</div>
            <div class="form-group"><textarea class="form-control" id="spLeadership" rows="2" placeholder="Key founders and executives..." ${dis}>${s.leadershipTeam || ''}</textarea></div>

            <div class="profile-section-title">Achievements</div>
            <div class="form-group"><textarea class="form-control" id="spAchievements" rows="2" placeholder="Awards, milestones, and traction..." ${dis}>${s.achievements || ''}</textarea></div>

            ${editable ? `
            <div style="display:flex; justify-content:flex-end; margin-top:20px; padding-top:20px; border-top:1px solid #f3f4f6">
                <button class="btn btn-success" onclick="saveStartupProfile('${s._id}')">💾 Save Changes</button>
            </div>` : ''}
        </div>
    `;
}

async function toggleStartupEdit(sid, state) {
    const s = await api(`/api/startups/${sid}`);
    const el = $('startup-main');
    if(el) await renderStartupProfile(el, s, state);
}

async function saveStartupProfile(sid) {
    const data = {
        name: $('spName').value,
        tagline: $('spTagline').value,
        industry: $('spIndustry').value,
        stage: $('spStage').value,
        location: $('spLocation').value,
        founded: $('spFounded').value,
        teamSize: Number($('spTeamSize').value),
        website: $('spWebsite').value,
        valuation: Number($('spValuation').value),
        revenue: Number($('spRevenue').value),
        customers: Number($('spCustomers').value),
        growthRate: Number($('spGrowthRate').value),
        description: $('spDesc').value,
        businessModel: $('spBizModel').value,
        targetMarket: $('spTargetMarket').value,
        leadershipTeam: $('spLeadership').value,
        achievements: $('spAchievements').value
    };

    const res = await api(`/api/startups/${sid}`, 'PUT', data);
    if (res.error) return toast(res.error, 'error');

    toast('Startup profile updated successfully!', 'success');
    renderSection('startup', 'profile');
}

function myStartupCardHTML(s){
  const ai=s.aiAnalysis||{};
  return `<div class="startup-card">
    <div class="startup-card-header">
      <div style="display:flex;align-items:center;gap:10px">
        <div class="startup-logo">${s.name?.charAt(0)||'S'}</div>
        <div><div class="startup-name">${s.name}</div><div class="startup-tagline">${s.tagline||s.industry}</div></div>
      </div>
      <div style="margin-top:8px;display:flex;gap:6px;flex-wrap:wrap">
        <span class="badge badge-blue">${s.industry}</span><span class="badge badge-purple">${s.stage}</span>
        ${ai.riskLevel?`<span class="badge ${riskCol(ai.riskLevel)}">${ai.riskLevel} Risk</span>`:''}
      </div>
    </div>
    <div class="startup-card-body">
      ${ai.startupScore?`<div class="metric-row"><span class="metric-label">Score</span><span class="metric-value" style="color:var(--primary)">${ai.startupScore}</span></div>
      <div class="metric-row"><span class="metric-label">Success Prob.</span><span class="metric-value" style="color:var(--success)">${ai.successProbability?.probability||0}%</span></div>`:''}
      <div class="metric-row"><span class="metric-label">Funding Goal</span><span class="metric-value">${fmt(s.fundingGoal)}</span></div>
      <div style="display:flex;gap:8px;margin-top:10px">
        <button class="btn btn-primary btn-sm" style="flex:1" onclick="openDetail(${JSON.stringify(s).replace(/"/g,'&quot;')},'startup')">Details</button>
        <button class="btn btn-outline btn-sm" onclick="openContactInv('${s._id}','${s.name}',${JSON.stringify(ai).replace(/"/g,'&quot;')})">Contact Investor</button>
      </div>
      <button class="btn btn-success btn-sm" style="width:100%;margin-top:8px;display:flex;align-items:center;justify-content:center;gap:6px" onclick="openMatches('${s._id}')">
        <span>🤖</span> View AI Matches
      </button>
    </div>
  </div>`;
}

async function renderStartupAnalysis(el){
  const res=await api(`/api/startups?userId=${currentUser._id}&limit=50`);
  const mine=res.startups||[];
  if(!mine.length){ el.innerHTML='<div class="card" style="text-align:center;padding:48px;color:#6b7280">Register your startup first to see ML analysis.</div>'; return; }
  // Show analysis for all startups with a selector
  const first=mine[0]; const ai=first.aiAnalysis||{}; const proj=ai.financialProjections||{};
  el.innerHTML=`
    <div class="section-header">
      <div class="section-title">ML Analysis</div>
      ${mine.length>1?`<select class="form-control form-select" style="width:auto" onchange="loadStartupAnalysis(this.value)">
        ${mine.map(s=>`<option value="${s._id}">${s.name}</option>`).join('')}</select>`:''}
    </div>
    <div id="analysisContent">${renderAnalysisContent(first)}</div>`;
}

function renderAnalysisContent(s){
  const ai=s.aiAnalysis||{}; const proj=ai.financialProjections||{};
  const p1=typeof proj.year1==='object'?proj.year1.revenue:proj.year1||0;
  const p2=typeof proj.year2==='object'?proj.year2.revenue:proj.year2||0;
  const p3=typeof proj.year3==='object'?proj.year3.revenue:proj.year3||0;
  return `
    <div class="stats-grid">
      <div class="stat-card"><div class="stat-value" style="color:var(--primary)">${ai.startupScore||0}</div><div class="stat-label">Startup Score</div></div>
      <div class="stat-card"><div class="stat-value" style="color:var(--success)">${ai.successProbability?.probability||0}%</div><div class="stat-label">Success Probability</div></div>
      <div class="stat-card"><div class="stat-value" style="color:var(--secondary)">${ai.investmentScore||0}</div><div class="stat-label">Investment Score</div></div>
      <div class="stat-card"><div class="stat-value" style="font-size:1.2rem;color:${recCol(ai.recommendation)}">${ai.recommendation||'Hold'}</div><div class="stat-label">Recommendation</div></div>
    </div>
    ${fullAnalysisHTML(ai,proj,s)}
    <div class="card" style="margin-top:14px"><canvas id="analysisChart" height="120"></canvas></div>`;
}

async function loadStartupAnalysis(sid){
  const all=await api(`/api/startups?userId=${currentUser._id}&limit=50`);
  const s=(all.startups||[]).find(x=>x._id===sid);
  if(!s) return;
  $('analysisContent').innerHTML=renderAnalysisContent(s);
  drawAnalysisChart(s);
}

function drawAnalysisChart(s){
  const proj=s.aiAnalysis?.financialProjections||{};
  const p1=typeof proj.year1==='object'?proj.year1.revenue:proj.year1||0;
  const p2=typeof proj.year2==='object'?proj.year2.revenue:proj.year2||0;
  const p3=typeof proj.year3==='object'?proj.year3.revenue:proj.year3||0;
  setTimeout(()=>makeChart('analysisChart',{type:'bar',data:{labels:['Year 1','Year 2','Year 3'],datasets:[{label:'Revenue (₹)',data:[p1,p2,p3],backgroundColor:['rgba(37,99,235,.8)','rgba(124,58,237,.8)','rgba(16,185,129,.8)'],borderRadius:8}]},options:{responsive:true,scales:{y:{ticks:{callback:v=>'₹'+fmtN(v)}}}}}),100);
}

async function renderFindInvestors(el){
  const res=await api('/api/users?type=investor');
  el.innerHTML=`<div class="section-title" style="margin-bottom:18px">Find Investors</div>
    <div class="card-grid">${(res||[]).map(u=>`
    <div class="card card-hover">
      <div style="display:flex;align-items:center;gap:12px;margin-bottom:12px">
        <img src="${u.avatar||`https://api.dicebear.com/7.x/avataaars/svg?seed=${u.name}`}" class="avatar" style="width:46px;height:46px">
        <div><div style="font-weight:700">${u.name}</div><div style="color:#6b7280;font-size:.8rem">${u.email}</div></div>
      </div>
      <span class="badge badge-blue">Investor</span>
      ${u.bio?`<p style="font-size:.82rem;color:#6b7280;margin:8px 0">${u.bio}</p>`:''}
      <div style="display:flex;gap:8px;margin-top:12px">
        <button class="btn btn-primary btn-sm" style="flex:1" onclick="openContactInvByUser('${u._id}','${u.name}')">Contact</button>
        <button class="btn btn-outline btn-sm" onclick="openChatModal('${u._id}','${u.name}','${u.avatar||''}')">Message</button>
      </div>
    </div>`).join('')||'<div class="card" style="text-align:center;color:#6b7280;padding:28px">No investors registered yet</div>'}
  </div>`;
}

// ══════════════════════════════════════════════════════════════════════════════
// INVESTOR SECTIONS
// ══════════════════════════════════════════════════════════════════════════════
async function renderInvestorOverview(el){
  const [ss,notifs]=await Promise.all([api('/api/startups?limit=50'),api(`/api/notifications/${currentUser._id}`)]);
  const reqs=(notifs.notifications||[]).filter(n=>n.type==='investment_request');
  el.innerHTML=`
    <div class="stats-grid">
      <div class="stat-card"><div class="stat-value" style="color:var(--primary)">${ss.pagination?.total||0}</div><div class="stat-label">Startups Listed</div></div>
      <div class="stat-card"><div class="stat-value" style="color:var(--warning)">${reqs.length}</div><div class="stat-label">Investment Requests</div></div>
      <div class="stat-card"><div class="stat-value" style="color:var(--success)">Active</div><div class="stat-label">Platform</div></div>
    </div>
    <div class="section-header"><div class="section-title">Recent Investment Requests</div></div>
    ${reqs.length?reqs.slice(0,4).map(n=>`
      <div class="card" style="margin-bottom:10px;cursor:pointer" onclick="openNotif('${n._id}','investor',${JSON.stringify(n).replace(/"/g,'&quot;')})">
        <div style="display:flex;justify-content:space-between;align-items:center">
          <div><div style="font-weight:700">${n.title}</div><div style="color:#6b7280;font-size:.83rem;margin-top:3px">${n.message}</div></div>
          <span class="badge ${n.isRead?'badge-blue':'badge-yellow'}">${n.isRead?'Read':'New'}</span>
        </div>
      </div>`).join(''):'<div class="card" style="text-align:center;color:#6b7280;padding:24px">No investment requests yet</div>'}
    <div id="investorUpcomingCalls"></div>
    <div class="section-header" style="margin-top:22px"><div class="section-title">Top Startups</div></div>
    <div class="card-grid">${(ss.startups||[]).slice(0,3).map(s=>startupCardHTML(s,'investor')).join('')}</div>`;
    renderUpcomingCalls('investorUpcomingCalls');
}

async function renderInvestorRequests(el){
  const res=await api('/api/investor/requests');
  const reqs=res.requests||[];
  el.innerHTML=`<div class="section-title" style="margin-bottom:18px">Investor Management Dashboard (${reqs.length})</div>
    ${reqs.length?reqs.map(r=>`
    <div class="card" style="margin-bottom:14px; position:relative">
      <div style="position:absolute; top:20px; right:20px; display:flex; gap:8px">
        <span class="badge ${prioCol(r.priority)}">${r.priority} Priority</span>
        <span class="badge ${statusCol(r.status)}" style="text-transform:capitalize">${r.status}</span>
      </div>
      <div style="margin-bottom:15px">
        <div style="font-weight:800; font-size:1.1rem; color:var(--primary)">${r.startupName||'Startup Pitch'}</div>
        <div style="font-size:.78rem; color:var(--gray); margin-top:2px">Submitted ${timeAgo(r.createdAt)}</div>
      </div>
      
      <div style="display:grid; grid-template-columns:1fr 1fr; gap:20px; margin-bottom:15px">
        <div>
          <div style="font-weight:700; font-size:.85rem; margin-bottom:5px">Pitch Summary</div>
          <p style="font-size:.83rem; color:#4b5563; line-height:1.5">${r.message||'No summary provided.'}</p>
        </div>
        <div style="background:#f9fafb; padding:12px; border-radius:10px; border:1px solid #e5e7eb">
          <div style="font-weight:700; font-size:.8rem; margin-bottom:6px">Communication Preferences</div>
          <div style="font-size:.78rem; margin-bottom:4px"><b>Method:</b> ${r.communication?.method||'N/A'}</div>
          <div style="font-size:.78rem"><b>Availability:</b> ${r.communication?.availability||'N/A'}</div>
          <div style="font-size:.78rem; margin-top:6px"><b>Funding Goal:</b> ${r.fundingGoal!=null && r.fundingGoal!==''?fmt(Number(r.fundingGoal)||0):'N/A'}</div>
        </div>
      </div>
      
      <div style="background:#ffffff; padding:12px; border-radius:10px; border:1px solid #f3f4f6; margin-bottom:14px">
        <div style="font-weight:700; font-size:.85rem; margin-bottom:8px">Pitch Builder Details</div>
        <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px; font-size:.8rem; color:#374151">
          <div><b>Timeframe:</b> ${r.pitchDetails?.timeframe || 'N/A'}</div>
          <div><b>Business Model:</b> ${r.pitchDetails?.businessModel || 'N/A'}</div>
          <div style="grid-column:1/-1"><b>Competition:</b> ${r.pitchDetails?.competition || 'N/A'}</div>
          <div style="grid-column:1/-1"><b>Unique Value Proposition:</b> ${r.pitchDetails?.uvp || 'N/A'}</div>
        </div>
      </div>

      <div style="display:flex; gap:8px; flex-wrap:wrap; border-top:1px solid #f3f4f6; padding-top:14px">
        <button class="btn btn-outline btn-sm" onclick="openPitchModal(${JSON.stringify(r).replace(/\"/g,'&quot;')})">View Full Pitch</button>
        <button class="btn btn-primary btn-sm" onclick="viewStartupFromRequestObj(${JSON.stringify(r).replace(/\"/g,'&quot;')})">View Detailed Strategy</button>
        <button class="btn btn-success btn-sm" onclick="updateReqStatus('${r._id}','interested')">Mark Interested</button>
        <button class="btn btn-outline btn-sm" onclick="openChatModal('${r.senderId}','${r.startupName||'Founder'}','')">Message Founder</button>
        <button class="btn btn-outline btn-sm" onclick="openSchedCall('${r.senderId}','${r.startupName||''}')">Schedule Call</button>
        <button class="btn btn-danger btn-sm" style="margin-left:auto" onclick="dismissReq('${r._id}')">Dismiss</button>
      </div>
    </div>`).join(''):'<div class="card" style="text-align:center;color:#6b7280;padding:40px">You have no active investment requests.</div>'}`;
}

function openPitchModal(req){
  let overlay = $('pitchRequestModal');
  if(!overlay){
    overlay = document.createElement('div');
    overlay.id = 'pitchRequestModal';
    overlay.className = 'modal-overlay hidden';
    overlay.innerHTML = `
      <div class="modal" style="max-width:720px">
        <div class="modal-header">
          <div class="modal-title">Pitch Builder – Full Details</div>
          <button class="modal-close" onclick="closeM('pitchRequestModal')">✕</button>
        </div>
        <div class="modal-body" id="pitchRequestModalBody"></div>
        <div class="modal-footer">
          <button class="btn btn-outline" onclick="closeM('pitchRequestModal')">Close</button>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    overlay.addEventListener('click',e=>{ if(e.target===overlay) closeM('pitchRequestModal'); });
  }
  const body = $('pitchRequestModalBody');
  const funding = (req && req.fundingGoal!=null && req.fundingGoal!=='') ? fmt(Number(req.fundingGoal)||0) : 'N/A';
  body.innerHTML = `
    <div class="card" style="margin-bottom:12px">
      <div style="font-weight:800; font-size:1.05rem; color:var(--primary)">${req.startupName||'Startup Pitch'}</div>
      <div style="font-size:.78rem; color:#6b7280; margin-top:4px">Submitted ${req.createdAt?timeAgo(req.createdAt):''}</div>
    </div>
    <div class="card" style="margin-bottom:12px">
      <div style="font-weight:700; margin-bottom:8px">Executive Summary</div>
      <div style="white-space:pre-wrap; color:#374151; line-height:1.55">${req.message||'N/A'}</div>
    </div>
    <div style="display:grid; grid-template-columns:1fr 1fr; gap:12px">
      <div class="card">
        <div style="font-weight:700; margin-bottom:8px">Communication</div>
        <div style="font-size:.85rem; color:#374151"><b>Method:</b> ${req.communication?.method||'N/A'}</div>
        <div style="font-size:.85rem; color:#374151; margin-top:4px"><b>Availability:</b> ${req.communication?.availability||'N/A'}</div>
      </div>
      <div class="card">
        <div style="font-weight:700; margin-bottom:8px">Funding</div>
        <div style="font-size:.85rem; color:#374151"><b>Funding Goal:</b> ${funding}</div>
        <div style="font-size:.85rem; color:#374151; margin-top:4px"><b>Timeframe:</b> ${req.pitchDetails?.timeframe||'N/A'}</div>
      </div>
    </div>
    <div class="card" style="margin-top:12px">
      <div style="font-weight:700; margin-bottom:8px">Strategy</div>
      <div style="font-size:.85rem; color:#374151; margin-bottom:6px"><b>Business Model:</b> ${req.pitchDetails?.businessModel||'N/A'}</div>
      <div style="font-size:.85rem; color:#374151; margin-bottom:6px"><b>Competition Analysis:</b> ${req.pitchDetails?.competition||'N/A'}</div>
      <div style="font-size:.85rem; color:#374151"><b>Unique Value Proposition:</b> ${req.pitchDetails?.uvp||'N/A'}</div>
    </div>
  `;
  openM('pitchRequestModal');
}

async function updateReqStatus(rid, status){
    const res=await api(`/api/investor/requests/${rid}/status`, 'PUT', {status});
    if(res.error) return toast(res.error, 'error');
    toast(`Status updated to ${status}`, 'success');
    renderSection('investor','requests');
}

async function viewStartupFromRequestObj(req){
    await api(`/api/investor/requests/${req._id}/status`, 'PUT', {status: 'reviewed'});
    const s=await api(`/api/startups/${req.startupId}`);
    openDetail(s, 'investor', req);
    renderSection('investor','requests');
}

async function dismissReq(rid){
    if(!confirm('Are you sure you want to dismiss this request?')) return;
    const res=await api(`/api/investor/requests/${rid}/status`, 'PUT', {status: 'dismissed'});
    if(res.error) return toast(res.error, 'error');
    toast('Request dismissed', 'warning');
    renderSection('investor','requests');
}

async function viewStartupFromRequest(startupId, reqId){
    await api(`/api/investor/requests/${reqId}/status`, 'PUT', {status: 'reviewed'});
    const s=await api(`/api/startups/${startupId}`);
    openDetail(s, 'investor');
    renderSection('investor','requests');
}

async function renderMLInsights(el){
  const res=await api('/api/startups?limit=50'); const startups=res.startups||[];
  if(!startups.length){ el.innerHTML='<div class="card" style="text-align:center;padding:40px;color:#6b7280">No startups to analyze yet.</div>'; return; }
  el.innerHTML=`
    <div class="section-header">
      <div class="section-title"> ML Insights Engine</div>
      <select class="form-control form-select" style="width:auto" id="mlStartupSel" onchange="loadMLForStartup(this.value)">
        ${startups.map(s=>`<option value="${s._id}">${s.name}</option>`).join('')}
      </select>
    </div>
    <div id="mlInsightsContent"></div>`;
  loadMLForStartup(startups[0]._id);
}

async function loadMLForStartup(sid){
  const all=await api('/api/startups?limit=50'); const s=(all.startups||[]).find(x=>x._id===sid); if(!s) return;
  const ai=s.aiAnalysis||{}; const proj=ai.financialProjections||{};
  const mlDebug=await api('/api/ml/debug','POST',{fundingGoal:ai.fundingRequirement||s.fundingGoal||50000,startupScore:ai.startupScore||70,confidenceScore:ai.confidenceScore||75,riskLevel:ai.riskLevel||'Medium',domain:ai.domain||s.industry||'Technology',teamSize:5,marketSize:(ai.fundingRequirement||50000)*10,founderExperience:3,productStage:'mvp'});
  const prob=ai.successProbability?.probability||Math.round((mlDebug.success_model?.probability||0.5)*100);
  const invScore=ai.investmentScore||0;
  $('mlInsightsContent').innerHTML=`
    <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:16px;margin-bottom:20px">
      <div class="card" style="text-align:center"><div style="font-size:2.2rem;font-weight:900;color:var(--success)">${Math.round(prob)}%</div><div style="font-size:.8rem;color:#6b7280;margin-top:4px">Success Probability</div><div style="font-size:.72rem;font-weight:600;color:var(--primary);margin-top:5px">Random Forest Classifier</div></div>
      <div class="card" style="text-align:center"><div style="font-size:2.2rem;font-weight:900;color:var(--secondary)">${invScore}</div><div style="font-size:.8rem;color:#6b7280;margin-top:4px">Investment Score</div><div style="font-size:.72rem;font-weight:600;margin-top:5px;color:${recCol(ai.recommendation)}">${ai.recommendation||'Hold'}</div></div>
      <div class="card" style="text-align:center"><div style="font-size:1.5rem;font-weight:900;color:var(--warning)">${fmt(ai.fundingRequirement||s.fundingGoal)}</div><div style="font-size:.8rem;color:#6b7280;margin-top:4px">Funding Goal</div><span class="badge ${riskCol(ai.riskLevel||'Medium')}">${ai.riskLevel||'Medium'} Risk</span></div>
    </div>
    ${fullAnalysisHTML(ai,proj,s)}
    ${mlDebug.feature_names?`
    <div class="card" style="margin-top:14px">
      <div style="font-weight:700;margin-bottom:14px">AI Decision Factors</div>
      ${mlDebug.feature_names.map(f=>{const fi=(mlDebug.success_model?.feature_importance||mlDebug.logistic_regression?.coefficients||{})[f]||0;const pct=Math.min(100,Math.abs(fi)*500);return `<div style="margin-bottom:8px"><div style="display:flex;justify-content:space-between;font-size:.79rem;margin-bottom:3px"><span style="font-weight:600">${f}</span><span style="font-weight:700;color:var(--primary)">${fi.toFixed(4)}</span></div><div class="progress"><div class="progress-bar" style="width:${pct}%;background:var(--primary)"></div></div></div>`;}).join('')}
    </div>`:''}
    
    <div class="card" style="margin-top:14px"><canvas id="mlProjChart" height="110"></canvas></div>`;
  const p1=typeof proj.year1==='object'?proj.year1.revenue:proj.year1||0;
  const p2=typeof proj.year2==='object'?proj.year2.revenue:proj.year2||0;
  const p3=typeof proj.year3==='object'?proj.year3.revenue:proj.year3||0;
  setTimeout(()=>makeChart('mlProjChart',{type:'line',data:{labels:['Year 1','Year 2','Year 3'],datasets:[{label:'Projected Revenue (₹)',data:[p1,p2,p3],borderColor:'#7c3aed',backgroundColor:'rgba(124,58,237,.1)',tension:.4,fill:true,pointRadius:6}]},options:{responsive:true,plugins:{legend:{display:true}},scales:{y:{ticks:{callback:v=>'₹'+fmtN(v)}}}}}),100);
}

async function viewStartupFromNotif(startupId,notifId){
  if(notifId) await api(`/api/notifications/${notifId}/read`,'PUT');
  const s=await api(`/api/startups/${startupId}`); openDetail(s,'investor'); loadNotifs('investor');
}

// ══════════════════════════════════════════════════════════════════════════════
// BROWSE STARTUPS (shared for all roles)
// ══════════════════════════════════════════════════════════════════════════════
async function renderBrowseStartups(el,role){
  const res=await api('/api/startups?limit=100'); const all=res.startups||[];
  el.innerHTML=`
    <div class="section-header">
      <div class="section-title">${role==='startup'?'Browse All Startups':'Discover Startups'}</div>
      <div style="display:flex; gap:10px; align-items:center">
        ${(role==='student'||role==='startup')?`<button class="btn btn-outline btn-sm" onclick="openM('addStartupModal')">+ Register Startup</button><button class="btn btn-primary btn-sm" onclick="openM('addIdeaModal')">+ Post Idea</button>`:''}
        ${role==='startup'?`<button class="btn btn-primary btn-sm" onclick="openM('addStartupModal')">+ Add Yours</button>`:''}
      </div>
    </div>
    <div class="search-bar">
      <input class="search-input" id="startupSearch" placeholder="Search startups..." oninput="filterGrid('startup-browse-grid',this.value)">
      <select class="form-control form-select" style="width:auto" onchange="filterStartupsByIndustry(this.value,'startup-browse-grid')">
        <option value="">All Industries</option>
        ${[...new Set(all.map(s=>s.industry))].map(i=>`<option>${i}</option>`).join('')}
      </select>
    </div>
    <div class="card-grid" id="startup-browse-grid">${all.map(s=>startupCardHTML(s,role)).join('')}</div>`;
}

// ══════════════════════════════════════════════════════════════════════════════
// MESSAGES (Full conversation UI)
// ══════════════════════════════════════════════════════════════════════════════
async function renderMessages(el){
  const convos=await api('/api/conversations');
  el.innerHTML=`
    <div class="section-title" style="margin-bottom:14px">Messages</div>
    <div class="messages-layout">
      <div class="conv-list">
        <div class="conv-list-header">Conversations <span style="color:var(--gray);font-weight:400;font-size:.8rem">(${convos.length})</span></div>
        ${convos.length?convos.map(c=>`
          <div class="conv-item" id="conv-${c.roomId}" onclick="openConversation('${c.roomId}','${c.partnerId}','${c.partnerName}','${c.partnerAvatar}','${c.partnerType}')">
            <img src="${c.partnerAvatar||`https://api.dicebear.com/7.x/avataaars/svg?seed=${c.partnerName}`}" class="conv-avatar">
            <div style="flex:1;min-width:0">
              <div class="conv-name">${c.partnerName}</div>
              <div class="conv-last">${c.lastMessage||'...'}</div>
            </div>
            ${c.unread>0?`<span class="conv-unread">${c.unread}</span>`:''}
          </div>`).join('')
        :'<div style="padding:24px;text-align:center;color:#6b7280;font-size:.85rem">No conversations yet.<br>Message an investor or startup to start.</div>'}
      </div>
      <div class="msg-area" id="msgArea">
        <div class="msg-empty"><div style="text-align:center"><div style="font-size:2.5rem;margin-bottom:12px"></div><p>Select a conversation or<br>find someone to message</p></div></div>
      </div>
    </div>`;
}

async function renderUpcomingCalls(containerId){
    const el = $(containerId); if(!el) return;
    const res = await api('/api/calls');
    const calls = (res || []).filter(c => c.status === 'scheduled');
    if(!calls.length) return;
    
    el.innerHTML = `
        <div class="section-header" style="margin-top:22px"><div class="section-title">Upcoming Meetings</div></div>
        <div class="card" style="padding:15px">
            ${calls.map(c => {
                const partnerId = c.participants.find(p => p !== currentUser._id);
                const partnerName = c.partnerName || 'Partner';
                const isLive = Math.abs(new Date(c.scheduledAt) - Date.now()) < 1800000; // within 30 mins
                return `
                <div class="meeting-row" style="display:flex; justify-content:space-between; align-items:center; padding:10px 0; border-bottom:1px solid #f3f4f6">
                    <div>
                        <div style="font-weight:700; font-size:.9rem">${c.reason || 'Investment Pitch'}</div>
                        <div style="font-size:.78rem; color:var(--gray)">${partnerName} • ${new Date(c.scheduledAt).toLocaleString()}</div>
                    </div>
                    <div>
                        ${isLive ? '<span class="pulse-icon"></span>' : ''}
                        <button class="btn btn-success btn-sm" onclick="joinCallDirectly('${partnerId}','${partnerName}','${c.roomId||''}')">Join Now</button>
                        <button class="btn btn-outline btn-sm" onclick="joinCallFromMeeting('${partnerId}','${partnerName}')">Message</button>
                    </div>
                </div>`;
            }).join('')}
        </div>`;
}

function joinCallDirectly(partnerId, partnerName, roomId){
    activeChat = {partnerId, partnerName, roomId};
    startVideoCall();
}

function joinCallFromMeeting(partnerId, partnerName){
    activeChat = {partnerId, partnerName}; // Pre-set for video call if needed
    sNav(currentRole, 'messages', document.querySelector(`#${currentRole}Page [onclick*="messages"]`));
    setTimeout(() => openConversation(null, partnerId, partnerName, '', 'User'), 500); 
}

async function openConversation(roomId,partnerId,partnerName,partnerAvatar,partnerType){
  if(!roomId) roomId=[currentUser._id,partnerId].sort().join('_');
  document.querySelectorAll('.conv-item').forEach(c=>c.classList.remove('active'));
  const el=$(`conv-${roomId}`); if(el) el.classList.add('active');
  activeChat={roomId,partnerId,partnerName};
  socket.emit('join_room',roomId);
  await api(`/api/messages/${roomId}/read`,'PUT');
  const msgs=await api(`/api/messages/${roomId}`);
  const msgArea=$('msgArea');
  msgArea.innerHTML=`
    <div class="msg-area-header">
      <div style="display:flex;align-items:center;gap:10px">
        <img src="${partnerAvatar||`https://api.dicebear.com/7.x/avataaars/svg?seed=${partnerName}`}" class="avatar" style="width:38px;height:38px">
        <div><div style="font-weight:700;font-size:.95rem">${partnerName}</div><div style="font-size:.75rem;color:#6b7280;text-transform:capitalize">${partnerType}</div></div>
      </div>
      <div style="display:flex;gap:8px">
        <button class="btn btn-success btn-sm" onclick="openChatVideo('${partnerId}','${partnerName}')">Video Call</button>
        <button class="btn btn-outline btn-sm" onclick="openSchedCall('${partnerId}','${partnerName}')">Schedule</button>
      </div>
    </div>
    <div class="msg-area-messages" id="inlineMessages">
      ${msgs.map(m=>msgBubbleHTML(m)).join('')}
    </div>
    <div class="msg-area-input">
      <input class="form-control" id="inlineInput" placeholder="Type a message..." onkeydown="if(event.key==='Enter')sendInlineMsg()">
      <button class="btn btn-primary btn-sm" onclick="sendInlineMsg()">Send</button>
    </div>`;
  const box=$('inlineMessages'); if(box) box.scrollTop=box.scrollHeight;
  // Override socket message handler for inline
  socket.off('receive_message');
  socket.on('receive_message',msg=>{ if(msg.roomId===activeChat.roomId){ const b=$('inlineMessages'); if(b){b.insertAdjacentHTML('beforeend',msgBubbleHTML(msg));b.scrollTop=b.scrollHeight;} } });
}

function msgBubbleHTML(msg){
  const isMe=msg.senderId===currentUser._id;
  return `<div style="display:flex;flex-direction:column;align-items:${isMe?'flex-end':'flex-start'}">
    ${!isMe?`<div class="msg-sender" style="margin-left:4px">${msg.senderName}</div>`:''}
    <div class="msg-bubble ${isMe?'mine':'other'}">${msg.content}</div>
    <div style="font-size:.68rem;color:#9ca3af;margin-top:2px">${timeAgo(msg.timestamp)}</div>
  </div>`;
}

function sendInlineMsg(){
  const content=$('inlineInput')?.value.trim(); if(!content||!activeChat.roomId) return;
  socket.emit('send_message',{roomId:activeChat.roomId,senderId:currentUser._id,senderName:currentUser.name,content});
  $('inlineInput').value='';
}

// ══════════════════════════════════════════════════════════════════════════════
// PROFILE (view & edit)
// ══════════════════════════════════════════════════════════════════════════════
async function renderProfile(el, editable=false) {
    const role = getUserRole(currentUser);
    if(role === 'student') return renderStudentProfile(el, editable);
    if(role === 'investor') return renderInvestorProfile(el, editable);
    
    // Default/Startup Profile (Generic)
    const dis = editable ? '' : 'disabled';
    el.innerHTML = `
    <div class="section-header">
      <div class="section-title">My Profile</div>
      <button class="btn btn-primary btn-sm" onclick="renderProfile($('${el.id}'), ${!editable})">${editable ? '✓ View Mode' : '✎ Edit Profile'}</button>
    </div>
    <div class="profile-grid">
      <!-- Left: Info -->
      <div class="card" style="text-align:center">
        <div style="position:relative;display:inline-block;margin-bottom:15px">
          <img src="${currentUser.avatar || `https://api.dicebear.com/7.x/avataaars/svg?seed=${currentUser.name}`}" class="avatar" id="profileAvatarImg" style="width:120px;height:120px;border:3px solid var(--primary-light)">
        </div>
        <div style="font-size:1.3rem;font-weight:800;margin-bottom:4px">${currentUser.name}</div>
        <div style="color:#6b7280;font-size:.85rem;margin-bottom:8px">${currentUser.email}</div>
        <span class="badge badge-blue" style="font-size:.8rem;padding:4px 14px">${currentUser.userType||'User'}</span>
        <div class="metric-row" style="margin-top:14px"><span class="metric-label">Member Since</span><span class="metric-value" style="font-size:.83rem">${new Date(currentUser.createdAt||Date.now()).toLocaleDateString()}</span></div>
      </div>
      <!-- Right: Edit Form -->
      <div class="card">
        <div class="tabs">
          <button class="tab active" onclick="switchProfileTab('edit',this)">Edit Profile</button>
          <button class="tab" onclick="switchProfileTab('security',this)">Security</button>
        </div>
        <div id="profileEditTab">
          <div class="form-group"><label class="form-label">Full Name</label><input class="form-control" id="pName" value="${currentUser.name||''}"></div>
          <div class="form-group"><label class="form-label">Bio</label><textarea class="form-control" id="pBio" rows="3" placeholder="Tell us about yourself...">${currentUser.bio||''}</textarea></div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
            <div class="form-group"><label class="form-label">Phone</label><input class="form-control" id="pPhone" value="${currentUser.phone||''}" placeholder="+91 XXXXX XXXXX"></div>
            <div class="form-group"><label class="form-label">Location</label><input class="form-control" id="pLocation" value="${currentUser.location||''}" placeholder="City, Country"></div>
          </div>
          <div class="form-group"><label class="form-label">Avatar URL (or leave blank for default)</label><input class="form-control" id="pAvatar" value="${currentUser.avatar||''}" placeholder="https://..." oninput="previewAvatar(this.value)"></div>
          <button class="btn btn-primary" onclick="saveProfile()">Save Changes</button>
        </div>
        <div id="profileSecurityTab" style="display:none">
          <div class="form-group"><label class="form-label">Current Password</label><input class="form-control" type="password" id="pCurPw" placeholder="••••••••"></div>
          <div class="form-group"><label class="form-label">New Password</label><input class="form-control" type="password" id="pNewPw" placeholder="••••••••"></div>
          <div class="form-group"><label class="form-label">Confirm New Password</label><input class="form-control" type="password" id="pConPw" placeholder="••••••••"></div>
          <button class="btn btn-danger" onclick="changePassword()">Update Password</button>
        </div>
      </div>
    </div>`;
}

async function renderInvestorProfile(el, editable=false) {
    const u = currentUser;
    const portfolio = u.portfolio || [];
    
    // Calculate Analytics
    const industryStats = portfolio.reduce((acc, item) => {
        const ind = item.industry || 'Other';
        acc[ind] = (acc[ind] || 0) + 1;
        return acc;
    }, {});
    
    // Pre-seed chart with preferences for immediate visualization
    (u.preferredIndustries || []).forEach(ind => {
        if (!industryStats[ind]) industryStats[ind] = 1;
        else industryStats[ind] += 0.5;
    });

    const industries = Object.keys(industryStats);
    const indData = Object.values(industryStats);
    
    const riskScores = { 'Low': 1, 'Medium': 2, 'High': 3 };
    const weightedRisk = portfolio.length ? 
        (portfolio.reduce((acc, item) => acc + (riskScores[item.riskCategory] || 2), 0) / portfolio.length).toFixed(1) : 0;
    const riskLevel = weightedRisk <= 1.5 ? 'Low' : weightedRisk <= 2.5 ? 'Medium' : 'High';

    el.innerHTML = `
        <div class="investor-header-card animate-fade-in">
            <div style="position: absolute; top: 20px; right: 20px; display:flex; gap:10px; z-index:100">
                <button class="btn btn-sm" style="background:rgba(255,255,255,0.2); backdrop-filter:blur(10px); color:#fff; border:1px solid rgba(255,255,255,0.3); font-weight:700" onclick="renderProfile($('${el.id}'), ${!editable})">
                    ${editable ? '✕ Cancel Changes' : '✎ Manage Portfolio'}
                </button>
            </div>
            <div class="student-avatar-large" style="border-color:rgba(0,148,136,0.3)">👤</div>
            <div class="student-name-lg">${u.name}</div>
            <div class="student-email-lg">${u.email}</div>
            <div style="display:flex; justify-content:center; gap:12px; margin-top:10px">
                <span class="badge" style="background:rgba(255,255,255,0.15); color:#fff; padding:6px 16px; font-size:0.85rem">Active Investor</span>
                <span class="badge" style="background:rgba(255,255,255,0.15); color:#fff; padding:6px 16px; font-size:0.85rem">${u.location || 'Global Focus'}</span>
            </div>
        </div>

        <!-- Investor Analytics Dashboard -->
        <div class="investor-kpi-bar animate-fade-in" style="animation-delay: 0.1s">
            <div class="chart-card">
                <h3 class="text-lg font-bold text-gray-900 mb-4" style="width:100%">Portfolio Allocation</h3>
                <div style="width:100%; height:200px"><canvas id="ipIndChart"></canvas></div>
            </div>
            <div class="chart-card" style="text-align:center">
                <h3 class="text-lg font-bold text-gray-900 mb-4" style="width:100%">Risk Profile</h3>
                <div class="text-4xl font-bold text-teal-600 mb-2" style="color:#0d9488">${riskLevel}</div>
                <p class="text-sm text-gray-500 font-medium">Weighted Score: ${weightedRisk}</p>
                <div class="mt-6 w-full px-8">
                     <div class="progress" style="height:10px">
                        <div class="progress-bar ${riskLevel === 'High' ? 'bg-red-500' : riskLevel === 'Medium' ? 'bg-yellow-500' : 'bg-green-500'}" 
                             style="width:${(weightedRisk/3)*100}%; background:${riskLevel==='High'?'#ef4444':riskLevel==='Medium'?'#f59e0b':'#10b981'}"></div>
                     </div>
                </div>
            </div>
        </div>

        <!-- Preferences & Targets -->
        <div class="animate-fade-in" style="animation-delay:0.2s; margin-top:20px">
            <div class="portfolio-section">
                <div class="portfolio-section-title"><span>🎯</span> Investment Strategy & Preferences</div>
                <div class="investor-preferences-grid">
                    <div>
                        <label class="form-label">Target Industries</label>
                        <div class="domain-pills" id="ipPrefIndustries" style="pointer-events:${editable?'auto':'none'}">
                            ${[...new Set(['Technology', 'FinTech', 'HealthTech', 'EdTech', 'CleanTech', 'AI/ML', 'SaaS', 'E-commerce', 'Crypto', ...(u.preferredIndustries || [])])].map(dom => `
                                <div class="domain-pill ${u.preferredIndustries?.includes(dom)?'active':''}" ${editable?`onclick="toggleDomainPill(this, '${dom}')"`:''}>${dom}</div>
                            `).join('')}
                        </div>
                    </div>
                    <div>
                        <div class="investor-grid" style="grid-template-columns: 1fr 1fr; gap: 15px; margin-bottom: 20px;">
                            <div class="card" style="padding: 15px; border-radius: 12px; background: #f0fdfa; border: 1px solid #99f6e4;">
                                <label class="form-label" style="font-size: 0.75rem; color: #0f766e; text-transform: uppercase;">Min Funding</label>
                                ${editable ? `<input class="form-control" type="number" id="ipMinF" value="${u.investmentLimits?.min || 0}" style="border-color: #5eead4">` : `<div style="font-size:1.25rem; font-weight:800; color:#0d9488">${fmt(u.investmentLimits?.min)}</div>`}
                            </div>
                            <div class="card" style="padding: 15px; border-radius: 12px; background: #f0fdfa; border: 1px solid #99f6e4;">
                                <label class="form-label" style="font-size: 0.75rem; color: #0f766e; text-transform: uppercase;">Max Funding</label>
                                ${editable ? `<input class="form-control" type="number" id="ipMaxF" value="${u.investmentLimits?.max || 0}" style="border-color: #5eead4">` : `<div style="font-size:1.25rem; font-weight:800; color:#0d9488">${fmt(u.investmentLimits?.max)}</div>`}
                            </div>
                        </div>
                        <div class="form-group">
                            <label class="form-label">Preferred Risk Level</label>
                            ${editable ? `
                            <select class="form-control" id="ipRiskTol">
                                <option value="Low" ${u.riskTolerance==='Low'?'selected':''}>Low</option>
                                <option value="Medium" ${u.riskTolerance==='Medium'?'selected':''}>Medium</option>
                                <option value="High" ${u.riskTolerance==='High'?'selected':''}>High</option>
                            </select>` : `<span class="badge ${riskCol(u.riskTolerance)}" style="padding: 6px 16px">${u.riskTolerance || 'Not Set'}</span>`}
                        </div>
                    </div>
                </div>
            </div>
        </div>

        <!-- Portfolio CRUD -->
        <div class="portfolio-section animate-fade-in" style="animation-delay:0.3s; margin-top:24px; pointer-events: ${editable?'auto':'none'}">
            <div class="flex justify-between items-center mb-6">
                <div class="portfolio-section-title" style="margin:0"><span>🏢</span> Portfolio Companies</div>
                ${editable ? `<button class="btn btn-sm btn-outline" style="border-radius:100px; padding:6px 20px" onclick="addIPPortfolioItem()">+ Add Startup</button>` : ''}
            </div>
            <div id="ipPortfolioList">
                ${portfolio.length ? portfolio.map((item, i) => `
                    <div class="portfolio-table-row animate-fade-in" style="animation-delay:${i*0.05}s">
                        <input class="form-control" placeholder="Company Name" value="${item.startupName}" onchange="updateIPPortfolio(${i}, 'startupName', this.value)">
                        <input class="form-control" type="number" placeholder="Invested (₹)" value="${item.investedAmount}" onchange="updateIPPortfolio(${i}, 'investedAmount', Number(this.value))">
                        <input class="form-control" type="number" placeholder="ROI (%)" value="${item.returnOnInvestment}" onchange="updateIPPortfolio(${i}, 'returnOnInvestment', Number(this.value))">
                        <select class="form-control" onchange="updateIPPortfolio(${i}, 'riskCategory', this.value)">
                            <option ${item.riskCategory==='Low'?'selected':''}>Low</option>
                            <option ${item.riskCategory==='Medium'?'selected':''}>Medium</option>
                            <option ${item.riskCategory==='High'?'selected':''}>High</option>
                        </select>
                        ${editable ? `<button class="btn btn-sm text-red-500" onclick="removeIPPortfolioItem(${i})"><svg style="width:18px;height:18px" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"></path></svg></button>` : ''}
                    </div>
                `).join('') : '<div class="text-center py-8 text-gray-500">No portfolio companies listed yet.</div>'}
            </div>
        </div>

        ${editable ? `
        <div class="animate-fade-in" style="max-width:1100px; margin: 20px auto; display:flex; justify-content:flex-end; gap:10px">
            <button class="btn btn-lg btn-primary" style="background:#0d9488; padding:14px 40px; box-shadow:0 10px 15px -3px rgba(13,148,136,0.3)" onclick="saveInvestorProfile()">💾 Save Portfolio Changes</button>
        </div>` : ''}
    `;

    // Initialize Chart
    if(industries.length) {
        setTimeout(() => {
            makeChart('ipIndChart', {
                type: 'doughnut',
                data: {
                    labels: industries,
                    datasets: [{
                        data: indData,
                        backgroundColor: ['#0d9488', '#0f766e', '#14b8a6', '#2dd4bf', '#5eead4', '#99f6e4'],
                        borderWidth: 0
                    }]
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    plugins: { legend: { position: 'bottom', labels: { boxWidth: 12, font: { size: 10 } } } },
                    cutout: '70%'
                }
            });
        }, 100);
    }
}

// Support functions for Investor Profile
function toggleDomainPill(el, val) {
    el.classList.toggle('active');
    updateInvestorAnalytics();
}

function updateInvestorAnalytics() {
    const portfolio = currentUser.portfolio || [];
    const industriesFromPills = Array.from(document.querySelectorAll('.domain-pill.active')).map(p => p.textContent);
    
    // Combine Portfolio and Preferences
    const stats = portfolio.reduce((acc, item) => {
        const ind = item.industry || 'Other';
        acc[ind] = (acc[ind] || 0) + 1;
        return acc;
    }, {});

    // Add selected industries that aren't in portfolio with a base weight
    industriesFromPills.forEach(ind => {
        if (!stats[ind]) stats[ind] = 1; // Base weight for visualization
        else stats[ind] += 0.5; // Emotional weight/Preference weight
    });

    const labels = Object.keys(stats);
    const data = Object.values(stats);

    if (chartInstances['ipIndChart']) {
        chartInstances['ipIndChart'].data.labels = labels;
        chartInstances['ipIndChart'].data.datasets[0].data = data;
        chartInstances['ipIndChart'].update();
    } else {
        // Fallback if chart isn't initialized
        console.warn('Investor chart instance not found during update');
    }
}

function addIPPortfolioItem() {
    if(!currentUser.portfolio) currentUser.portfolio = [];
    currentUser.portfolio.push({ startupName: '', investedAmount: 0, returnOnInvestment: 0, riskCategory: 'Medium', industry: 'Technology' });
    renderInvestorProfile($('investor-main'), true);
}

function removeIPPortfolioItem(idx) {
    currentUser.portfolio.splice(idx, 1);
    renderInvestorProfile($('investor-main'), true);
}

function updateIPPortfolio(idx, field, val) {
    currentUser.portfolio[idx][field] = val;
    // Don't re-render here to avoid losing focus during typing
}

async function saveInvestorProfile() {
    const industries = Array.from(document.querySelectorAll('.domain-pill.active')).map(p => p.textContent);
    const data = {
        investmentLimits: {
            min: Number($('ipMinF').value),
            max: Number($('ipMaxF').value)
        },
        riskTolerance: $('ipRiskTol').value,
        preferredIndustries: industries,
        portfolio: currentUser.portfolio || []
    };

    const res = await api('/api/auth/update', 'PUT', data);
    if(res.error) return toast(res.error, 'error');
    
    currentUser = res;
    toast('Investor portfolio updated!', 'success');
    
    // Explicitly refresh the profile view
    renderProfile($('investor-main'), false);
}


async function renderStudentProfile(el, editable=false) {
    const u = currentUser;
    const dis = editable ? '' : 'disabled';
    
    // FETCH METRICS
    const ideasRes = await api(`/api/ideas?userId=${u._id}`);
    const ideasCount = (ideasRes.ideas || []).length;
    const skillsCount = u.skills ? u.skills.split(',').length : 0;
    const achievementsCount = u.achievements ? u.achievements.split('\n').filter(a => a.trim()).length : 0;

    el.innerHTML = `
        <div class="student-header-card animate-fade-in">
            <div style="position: absolute; top: 20px; right: 20px; display:flex; gap:10px; z-index:100">
                <button class="btn btn-sm btn-outline" style="border-color:rgba(255,255,255,0.4); color:#fff" onclick="openM('addIdeaModal')">💡 Post New Idea</button>
                <button class="btn btn-sm btn-white" style="background:rgba(255,255,255,0.2); backdrop-filter:blur(10px); color:#fff; border:1px solid rgba(255,255,255,0.3); font-weight:700" onclick="renderProfile($('${el.id}'), ${!editable})">
                    ${editable ? '✕ Exit Edit Mode' : '✎ Edit Portfolio'}
                </button>
            </div>
            <div class="student-avatar-large">${u.avatar ? `<img src="${u.avatar}" class="avatar" style="width:100%;height:100%">` : '👤'}</div>
            <div class="student-name-lg">${u.name}</div>
            <div class="student-email-lg">${u.email}</div>
            <div style="display:flex; justify-content:center; gap:12px; margin-top:10px">
                <span class="badge" style="background:rgba(255,255,255,0.15); color:#fff; padding:6px 16px; font-size:0.85rem">${u.major || 'Academic Fellow'}</span>
                <span class="badge" style="background:rgba(255,255,255,0.15); color:#fff; padding:6px 16px; font-size:0.85rem">${u.university || 'The FundsNest'}</span>
            </div>
        </div>

        <div class="academic-kpi-bar animate-fade-in" style="animation-delay: 0.1s">
            <div class="academic-metric-card">
                <span class="metric-card-icon">🎓</span>
                <span class="metric-card-label">Overall GPA</span>
                <div class="metric-card-value">${u.gpa || 'N/A'}</div>
            </div>
            <div class="academic-metric-card">
                <span class="metric-card-icon">⚡</span>
                <span class="metric-card-label">Core Skills</span>
                <div class="metric-card-value">${skillsCount}</div>
            </div>
            <div class="academic-metric-card">
                <span class="metric-card-icon">🏆</span>
                <span class="metric-card-label">Achievements</span>
                <div class="metric-card-value">${achievementsCount}</div>
            </div>
            <div class="academic-metric-card">
                <span class="metric-card-icon">💡</span>
                <span class="metric-card-label">Ideas Shared</span>
                <div class="metric-card-value">${ideasCount}</div>
            </div>
        </div>

        <div class="portfolio-grid animate-fade-in" style="animation-delay: 0.2s">
            <!-- Left Column: Primary Details -->
            <div class="portfolio-left">
                <div class="portfolio-section" style="pointer-events: ${editable ? 'auto' : 'none'}; opacity: ${editable ? '1' : '0.98'}">
                    <div class="portfolio-section-title"><span>📝</span> About Me</div>
                    ${editable ? `<textarea class="form-control" id="psBio" rows="4">${u.bio || ''}</textarea>` : `<p style="color:#4b5563; line-height:1.7; font-size:0.95rem">${u.bio || 'No bio provided.'}</p>`}
                    
                    <div class="portfolio-section-title" style="margin-top:30px"><span>📍</span> Background Information</div>
                    <div class="form-grid-2">
                        <div class="form-group"><label class="form-label">Full Name</label><input class="form-control" id="psName" value="${u.name}" ${dis}></div>
                        <div class="form-group"><label class="form-label">University</label><input class="form-control" id="psUniv" value="${u.university || ''}" ${dis}></div>
                    </div>
                    <div class="form-grid-2">
                        <div class="form-group"><label class="form-label">Major</label><input class="form-control" id="psMajor" value="${u.major || ''}" ${dis}></div>
                        <div class="form-group"><label class="form-label">Overall GPA</label><input class="form-control" id="psGPA" value="${u.gpa || ''}" placeholder="e.g. 3.8/4.0" ${dis}></div>
                    </div>
                    <div class="form-group"><label class="form-label">Academic Year</label>
                        <select class="form-control" id="psYear" ${dis}>
                            <option ${u.academicYear==='Freshman'?'selected':''}>Freshman</option>
                            <option ${u.academicYear==='Sophomore'?'selected':''}>Sophomore</option>
                            <option ${u.academicYear==='Junior'?'selected':''}>Junior</option>
                            <option ${u.academicYear==='Senior'?'selected':''}>Senior</option>
                            <option ${u.academicYear==='Masters'?'selected':''}>Masters</option>
                        </select>
                    </div>
                </div>

                <div class="portfolio-section" style="pointer-events: ${editable ? 'auto' : 'none'}">
                    <div class="portfolio-section-title"><span>🌟</span> Achievements & Awards</div>
                    ${editable ? `<textarea class="form-control" id="psAchievements" rows="3" placeholder="List one per line...">${u.achievements || ''}</textarea>` : 
                      `<ul style="padding-left:18px; color:#4b5563; line-height:1.6">
                        ${(u.achievements || 'No achievements listed yet.').split('\n').filter(a => a.trim()).map(a => `<li style="margin-bottom:8px">${a}</li>`).join('') || '<li>No achievements listed yet.</li>'}
                      </ul>`}
                </div>
            </div>

            <!-- Right Column: Skills & Links -->
            <div class="portfolio-right">
                <div class="portfolio-section" style="pointer-events: ${editable ? 'auto' : 'none'}">
                    <div class="portfolio-section-title"><span>🛠️</span> Skills & Expertise</div>
                    ${editable ? `<textarea class="form-control" id="psSkills" placeholder="Comma separated: Java, Python, UI Design...">${u.skills || ''}</textarea>` : 
                      `<div class="skill-chips">
                        ${(u.skills || 'Add Skills').split(',').filter(s => s.trim()).map(s => `<span class="skill-chip">${s.trim()}</span>`).join('') || '<span style="color:#94a3b8">No skills listed</span>'}
                      </div>`}
                </div>

                <div class="portfolio-section" style="pointer-events: ${editable ? 'auto' : 'none'}">
                    <div class="portfolio-section-title"><span>🎨</span> Interests</div>
                    ${editable ? `<textarea class="form-control" id="psInterests" placeholder="Comma separated: Fintech, AI, Art...">${u.interests || ''}</textarea>` : 
                      `<div>
                        ${(u.interests || 'Add Interests').split(',').filter(i => i.trim()).map(i => `<div class="interest-item"><div class="interest-dot"></div>${i.trim()}</div>`).join('') || '<span style="color:#94a3b8">No interests listed</span>'}
                      </div>`}
                </div>

                <div class="portfolio-section" style="pointer-events: ${editable ? 'auto' : 'none'}">
                    <div class="portfolio-section-title"><span>🔗</span> Professional Links</div>
                    <div style="display:flex; flex-direction:column; gap:12px">
                        ${editable ? `
                            <div class="form-group"><label class="form-label">LinkedIn</label><input class="form-control" id="psLinkedIn" value="${u.linkedin || ''}" placeholder="URL"></div>
                            <div class="form-group"><label class="form-label">GitHub</label><input class="form-control" id="psGitHub" value="${u.github || ''}" placeholder="URL"></div>
                            <div class="form-group"><label class="form-label">Portfolio</label><input class="form-control" id="psPortfolio" value="${u.portfolio || ''}" placeholder="URL"></div>
                        ` : `
                            <a href="${u.linkedin || '#'}" target="_blank" class="profile-link-btn"><span>🔗</span> LinkedIn Profile</a>
                            <a href="${u.github || '#'}" target="_blank" class="profile-link-btn"><span>💻</span> GitHub Repository</a>
                            <a href="${u.portfolio || '#'}" target="_blank" class="profile-link-btn"><span>🌐</span> Personal Portfolio</a>
                        `}
                    </div>
                </div>
            </div>
        </div>

        ${editable ? `
        <div class="animate-fade-in" style="max-width:1100px; margin: 20px auto; display:flex; justify-content:flex-end">
            <button class="btn btn-lg btn-primary" style="background:#7c3aed; padding:14px 40px; box-shadow:0 10px 15px -3px rgba(124,58,237,0.3)" onclick="saveStudentProfile()">💾 Save Portfolio Changes</button>
        </div>` : ''}
    `;
}

async function saveStudentProfile() {
    const data = {
        name: $('psName')?.value,
        bio: $('psBio')?.value,
        university: $('psUniv')?.value,
        major: $('psMajor')?.value,
        academicYear: $('psYear')?.value,
        gpa: $('psGPA')?.value,
        skills: $('psSkills')?.value,
        achievements: $('psAchievements')?.value,
        interests: $('psInterests')?.value,
        linkedin: $('psLinkedIn')?.value,
        github: $('psGitHub')?.value,
        portfolio: $('psPortfolio')?.value
    };

    const res = await api('/api/auth/update', 'PUT', data);
    if (res.error) return toast(res.error, 'error');

    currentUser = res;
    toast('Profile updated successfully!', 'success');
    renderProfile($('student-main'), false);
}

function switchProfileTab(tab,btn){
  document.querySelectorAll('.tab').forEach(t=>t.classList.remove('active')); btn.classList.add('active');
  $('profileEditTab').style.display=tab==='edit'?'block':'none';
  $('profileSecurityTab').style.display=tab==='security'?'block':'none';
}

function previewAvatar(url){ const img=$('profileAvatarImg'); if(img&&url) img.src=url; }

async function saveProfile(){
  const updates={name:$('pName')?.value.trim()||currentUser.name,bio:$('pBio')?.value||'',phone:$('pPhone')?.value||'',location:$('pLocation')?.value||'',university:$('pUniversity')?.value||''};
  const avatarVal=$('pAvatar')?.value.trim(); if(avatarVal) updates.avatar=avatarVal;
  const res=await api('/api/auth/update','PUT',updates);
  if(res.error) return toast(res.error,'error');
  currentUser=res; toast('Profile updated!','success');
  loadDashboard(currentUser.userType);
}

async function changePassword(){
  const cur=$('pCurPw')?.value, nw=$('pNewPw')?.value, con=$('pConPw')?.value;
  if(!cur||!nw) return toast('Fill all password fields','warning');
  if(nw!==con) return toast('New passwords do not match','warning');
  if(nw.length<6) return toast('Password must be at least 6 characters','warning');
  const res=await api('/api/auth/update','PUT',{currentPassword:cur,newPassword:nw});
  if(res.error) return toast(res.error,'error');
  toast('Password changed!','success'); $('pCurPw').value=''; $('pNewPw').value=''; $('pConPw').value='';
}

// ══════════════════════════════════════════════════════════════════════════════
// SHARED CARD TEMPLATES
// ══════════════════════════════════════════════════════════════════════════════
function startupCardHTML(s,role){
  const ai=s.aiAnalysis||{}; const prob=ai.successProbability?.probability||0;
  return `<div class="startup-card">
    <div class="startup-card-header">
      <div style="display:flex;align-items:center;gap:10px">
        <div class="startup-logo">${s.name?.charAt(0)||'S'}</div>
        <div><div class="startup-name">${s.name}</div><div class="startup-tagline">${s.tagline||s.industry}</div></div>
      </div>
      <div style="margin-top:8px;display:flex;gap:5px;flex-wrap:wrap">
        <span class="badge badge-blue">${s.industry}</span><span class="badge badge-purple">${s.stage}</span>
        ${ai.riskLevel?`<span class="badge ${riskCol(ai.riskLevel)}">${ai.riskLevel} Risk</span>`:''}
      </div>
    </div>
    <div class="startup-card-body">
      <p style="font-size:.82rem;color:#6b7280;margin-bottom:10px">${(s.description||'').slice(0,90)}...</p>
      ${ai.startupScore?`<div style="margin-bottom:7px"><div style="display:flex;justify-content:space-between;font-size:.78rem;margin-bottom:3px"><span>Success Probability</span><span style="font-weight:700;color:var(--success)">${prob}%</span></div><div class="progress"><div class="progress-bar" style="width:${prob}%;background:var(--success)"></div></div></div>
      <div class="metric-row"><span class="metric-label">Funding Goal</span><span class="metric-value">${fmt(s.fundingGoal)}</span></div>`:''}
      <button class="btn btn-primary btn-sm" style="width:100%;margin-top:10px" onclick="openDetail(${JSON.stringify(s).replace(/"/g,'&quot;')},'${role}')">More Details →</button>
    </div>
  </div>`;
}

function ideaCardHTML(idea,role,showDelete=false){
  const ai=idea.aiAnalysis||{};
  return `<div class="card card-hover">
    <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:8px">
      <div style="font-weight:700;font-size:.95rem;flex:1">${idea.title}</div>
      <span class="badge ${riskCol(ai.riskLevel||'Medium')}">${ai.riskLevel||'Medium'} Risk</span>
    </div>
    <p style="font-size:.82rem;color:#6b7280;margin-bottom:10px">${(idea.description||'').slice(0,100)}...</p>
    <div style="display:flex;gap:5px;margin-bottom:10px;flex-wrap:wrap">
      <span class="badge badge-blue">${idea.category}</span><span class="badge badge-purple">${idea.stage}</span>
    </div>
    <div class="metric-row"><span class="metric-label">Funding Goal</span><span class="metric-value">${fmt(idea.fundingGoal)}</span></div>
    <div class="metric-row"><span class="metric-label">Author</span><span class="metric-value">${idea.author?.name||'Anonymous'}</span></div>
    ${ai.startupScore?`<div class="metric-row"><span class="metric-label">Score</span><span class="metric-value" style="color:var(--primary)">${ai.startupScore}</span></div>`:''}
    <div style="display:flex;gap:8px;margin-top:10px">
      <button class="btn btn-outline btn-sm" onclick="likeIdea('${idea._id}',this)">${idea.likes||0}</button>
      ${(role==='student'||role==='startup')?`<button class="btn btn-primary btn-sm" style="flex:1" onclick="openIdeaDetail(${JSON.stringify(idea).replace(/"/g,'&quot;')})">Details →</button>`:''}
      ${showDelete?`<button class="btn btn-danger btn-sm" onclick="deleteIdea('${idea._id}')">🗑</button>`:''}
    </div>
  </div>`;
}

// ══════════════════════════════════════════════════════════════════════════════
// STARTUP DETAIL MODAL
// ══════════════════════════════════════════════════════════════════════════════
async function openDetail(startup,role,pitchReq=null){
  if(typeof startup==='string') startup=await api(`/api/startups/${startup}`);
  const ai=startup.aiAnalysis||{}; const proj=ai.financialProjections||{};
  const p1=typeof proj.year1==='object'?proj.year1.revenue:proj.year1||0;
  const p2=typeof proj.year2==='object'?proj.year2.revenue:proj.year2||0;
  const p3=typeof proj.year3==='object'?proj.year3.revenue:proj.year3||0;
  const pf1=typeof proj.year1==='object'?proj.year1.profit:0;
  const pf2=typeof proj.year2==='object'?proj.year2.profit:0;
  const pf3=typeof proj.year3==='object'?proj.year3.profit:0;
  const hasPitch = !!(pitchReq && (pitchReq.message || pitchReq.fundingGoal!=null || pitchReq.communication || pitchReq.pitchDetails));
  $('modalSName').textContent=startup.name; $('modalSTagline').textContent=startup.tagline||startup.industry;
  $('modalSBody').innerHTML=`
    ${role==='investor' && hasPitch ? `
    <div class="analysis-section" style="border-left:4px solid var(--primary)">
      <div class="analysis-title">Pitch Builder (Request)</div>
      <div style="font-size:.85rem;color:#374151;line-height:1.55;white-space:pre-wrap">${pitchReq.message||'N/A'}</div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-top:12px">
        <div style="background:#f9fafb;padding:12px;border-radius:10px;border:1px solid #e5e7eb">
          <div style="font-weight:700;font-size:.8rem;margin-bottom:6px">Funding</div>
          <div style="font-size:.8rem"><b>Funding Goal:</b> ${pitchReq.fundingGoal!=null && pitchReq.fundingGoal!=='' ? fmt(Number(pitchReq.fundingGoal)||0) : 'N/A'}</div>
          <div style="font-size:.8rem;margin-top:4px"><b>Timeframe:</b> ${pitchReq.pitchDetails?.timeframe||'N/A'}</div>
        </div>
        <div style="background:#f9fafb;padding:12px;border-radius:10px;border:1px solid #e5e7eb">
          <div style="font-weight:700;font-size:.8rem;margin-bottom:6px">Communication</div>
          <div style="font-size:.8rem"><b>Method:</b> ${pitchReq.communication?.method||'N/A'}</div>
          <div style="font-size:.8rem;margin-top:4px"><b>Availability:</b> ${pitchReq.communication?.availability||'N/A'}</div>
        </div>
      </div>
      <div style="background:#ffffff;padding:12px;border-radius:10px;border:1px solid #f3f4f6;margin-top:12px">
        <div style="font-weight:700;font-size:.82rem;margin-bottom:8px">Strategy</div>
        <div style="font-size:.8rem;color:#374151;margin-bottom:6px"><b>Business Model:</b> ${pitchReq.pitchDetails?.businessModel||'N/A'}</div>
        <div style="font-size:.8rem;color:#374151;margin-bottom:6px"><b>Competition:</b> ${pitchReq.pitchDetails?.competition||'N/A'}</div>
        <div style="font-size:.8rem;color:#374151"><b>UVP:</b> ${pitchReq.pitchDetails?.uvp||'N/A'}</div>
      </div>
    </div>` : ''}
    <div style="font-size:.92rem;color:#374151;margin-bottom:14px;line-height:1.6">${(startup.description||'').split('.').slice(0,2).join('.')}.</div>
    <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:18px">
      <span class="badge badge-blue">${startup.industry}</span><span class="badge badge-purple">${startup.stage}</span>
      ${ai.riskLevel?`<span class="badge ${riskCol(ai.riskLevel)}">${ai.riskLevel} Risk</span>`:''}
      ${ai.domain?`<span class="badge badge-blue">${ai.domain}</span>`:''}
    </div>
    <div class="analysis-section">
      <div class="analysis-title">Business Metrics</div>
      <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:10px">
        <div class="stat-card card-sm"><div class="stat-value" style="font-size:1.1rem;color:var(--primary)">${ai.startupScore||0}</div><div class="stat-label">Startup Score</div></div>
        <div class="stat-card card-sm"><div class="stat-value" style="font-size:1.1rem;color:var(--success)">${ai.successProbability?.probability||0}%</div><div class="stat-label">Success Prob.</div></div>
        <div class="stat-card card-sm"><div class="stat-value" style="font-size:1.1rem;color:var(--secondary)">${ai.investmentScore||0}</div><div class="stat-label">Inv. Score</div></div>
        <div class="stat-card card-sm"><div class="stat-value" style="font-size:.95rem;color:${recCol(ai.recommendation)}">${ai.recommendation||'N/A'}</div><div class="stat-label">Recommendation</div></div>
      </div>
    </div>
    <div class="analysis-section">
      <div class="analysis-title">Financial Performance</div>
      <div class="metric-row"><span class="metric-label">Funding Goal</span><span class="metric-value">${fmt(startup.fundingGoal)}</span></div>
      <div class="metric-row"><span class="metric-label">Equity Offered</span><span class="metric-value">${startup.equityOffered||ai.equityOffered||10}%</span></div>
      <div class="metric-row"><span class="metric-label">Confidence Score</span><span class="metric-value">${Math.round(ai.confidenceScore||0)}%</span></div>
    </div>
    <div class="analysis-section">
      <div class="analysis-title">3-Year Financial Projections (Random Forest)</div>
      <div class="proj-grid">
        <div class="proj-card"><div class="proj-year">Year 1</div><div class="proj-revenue">${fmt(p1)}</div><div class="proj-profit ${pf1>=0?'pos':'neg'}">${pf1>=0?'+':''}${fmt(pf1)}</div></div>
        <div class="proj-card"><div class="proj-year">Year 2</div><div class="proj-revenue">${fmt(p2)}</div><div class="proj-profit ${pf2>=0?'pos':'neg'}">${pf2>=0?'+':''}${fmt(pf2)}</div></div>
        <div class="proj-card"><div class="proj-year">Year 3</div><div class="proj-revenue">${fmt(p3)}</div><div class="proj-profit ${pf3>=0?'pos':'neg'}">${pf3>=0?'+':''}${fmt(pf3)}</div></div>
      </div>
      <div style="margin-top:14px"><canvas id="modalProjChart" height="100"></canvas></div>
    </div>
    ${(startup.teamMembers||[]).length?`<div class="analysis-section"><div class="analysis-title">Team Members</div><div style="display:flex;gap:10px;flex-wrap:wrap">${startup.teamMembers.map(m=>`<div style="display:flex;align-items:center;gap:8px;background:#f9fafb;border:1px solid var(--border);border-radius:10px;padding:7px 11px"><img src="https://api.dicebear.com/7.x/avataaars/svg?seed=${m.name}" class="avatar" style="width:28px;height:28px"><div><div style="font-weight:600;font-size:.82rem">${m.name}</div><div style="font-size:.72rem;color:#6b7280">${m.role||''}</div></div></div>`).join('')}</div></div>`:''}
    ${ai.keywords?.length?`<div class="analysis-section"><div class="analysis-title">TF-IDF Keywords (NLP)</div><div>${ai.keywords.map(k=>`<span class="kw-chip">${k}</span>`).join('')}</div></div>`:''}
    ${ai.riskLabel?`<div class="analysis-section"><div class="analysis-title">Risk Assessment</div><span class="badge ${riskCol(ai.riskLevel)}" style="font-size:.85rem;padding:4px 14px">${ai.riskLabel}</span></div>`:''}
  `;
  $('modalSFooter').innerHTML=role==='student'?`<button class="btn btn-outline" onclick="closeM('startupDetailModal')">Close</button><button class="btn btn-primary" onclick="openJoinReq('${startup._id}','${startup.name}')">Request to Join</button>`
    :role==='investor'?`<button class="btn btn-outline" onclick="closeM('startupDetailModal')">Close</button><button class="btn btn-outline" onclick="openChatModal('${startup.userId||''}','${startup.name}','')">💬 Message</button><button class="btn btn-success" onclick="openSchedCall('${startup.userId||''}','${startup.name}')">📅 Schedule Call</button>`
    :`<button class="btn btn-outline" onclick="closeM('startupDetailModal')">Close</button><button class="btn btn-primary" onclick="openContactInv('${startup._id}','${startup.name}',${JSON.stringify(ai).replace(/"/g,'&quot;')})">Contact Investor</button>`;
  openM('startupDetailModal');
  setTimeout(()=>makeChart('modalProjChart',{type:'bar',data:{labels:['Year 1','Year 2','Year 3'],datasets:[{label:'Revenue',data:[p1,p2,p3],backgroundColor:'rgba(37,99,235,.8)',borderRadius:5},{label:'Profit/Loss',data:[pf1,pf2,pf3],backgroundColor:[pf1>=0?'rgba(16,185,129,.8)':'rgba(239,68,68,.8)',pf2>=0?'rgba(16,185,129,.8)':'rgba(239,68,68,.8)',pf3>=0?'rgba(16,185,129,.8)':'rgba(239,68,68,.8)'],borderRadius:5}]},options:{responsive:true,plugins:{legend:{display:true}},scales:{y:{ticks:{callback:v=>'₹'+fmtN(v)}}}}}),100);
}

function openIdeaDetail(idea){
  // Show idea like startup detail
  openDetail({_id:idea._id,name:idea.title,tagline:idea.category,description:idea.description,industry:idea.category,stage:idea.stage,fundingGoal:idea.fundingGoal,equityOffered:idea.equityOffered,aiAnalysis:idea.aiAnalysis,teamMembers:[]},currentRole);
}

// ══════════════════════════════════════════════════════════════════════════════
// ACTIONS
// ══════════════════════════════════════════════════════════════════════════════
async function likeIdea(id,btn){
  const res=await api(`/api/ideas/${id}/like`,'POST');
  if(btn) btn.textContent=`${res.likes||0}`;
  toast(`Liked!`,'success');
}

async function deleteIdea(id){
  if(!confirm('Delete this idea?')) return;
  await api(`/api/ideas/${id}`,'DELETE'); toast('Idea deleted','success');
  renderSection('student','myideas');
}

function openJoinReq(startupId,startupName){ activeJoinStartup={id:startupId,name:startupName}; closeM('startupDetailModal'); openM('joinModal'); }

async function submitJoin(){
  const role=$('joinRole')?.value.trim(), msg=$('joinMsg')?.value.trim();
  if(!role||!msg) return toast('Fill all fields','warning');
  const res=await api('/api/students/requests','POST',{startupId:activeJoinStartup.id,role,message:msg});
  if(res.error) return toast(res.error,'error');
  toast('Join request sent!','success'); closeM('joinModal'); $('joinRole').value=''; $('joinMsg').value='';
}

function openContactInv(startupId,startupName,analysis){
  activeContactStartup={id:startupId,name:startupName,analysis};
  api('/api/users?type=investor').then(investors=>{ $('invSelect').innerHTML=investors.map(i=>`<option value="${i._id}">${i.name} (${i.email})</option>`).join(''); });
  $('invMessage').value=`Hi, I'm reaching out regarding my startup "${startupName}". We are looking for investment.`;
  openM('contactInvModal');
}

function openContactInvByUser(investorId,investorName){
  activeContactStartup={direct:true,investorId,investorName};
  api('/api/users?type=investor').then(investors=>{ $('invSelect').innerHTML=investors.map(i=>`<option value="${i._id}" ${i._id===investorId?'selected':''}>${i.name}</option>`).join(''); });
  $('invMessage').value=`Hi ${investorName}, I'd like to discuss an investment opportunity.`;
  openM('contactInvModal');
}

let activeCommType = 'Video';
function selectCommType(btn, type){
    btn.parentElement.querySelectorAll('.user-type-btn').forEach(b=>b.classList.remove('active'));
    btn.classList.add('active');
    activeCommType = type;
}

function switchFormTab(section, btn){
    document.querySelectorAll('.form-tab').forEach(t=>t.classList.remove('active'));
    btn.classList.add('active');
    ['comm','pitch','strategy'].forEach(s => $(`formSection${s.charAt(0).toUpperCase() + s.slice(1)}`).style.display = s===section?'block':'none');
}

async function sendInvContact(){
  // ── VALIDATION ─────────────────────────────────────────────────────────────
  const validate = (id, tab, label) => {
    const val = $(id)?.value.trim();
    if(!val || val === '0') {
      toast(`Please fill out: ${label}`, 'warning');
      switchFormTab(tab, document.querySelector(`.form-tab[onclick*="${tab}"]`));
      $(id).focus();
      return false;
    }
    return val;
  };

  // Tab 1: Communication
  const investorId = $('invSelect')?.value;
  const availability = validate('invAvailability', 'comm', 'Availability');
  if(!availability) return;

  // Tab 2: The Pitch
  const message = validate('invMessage', 'pitch', 'Executive Summary');
  if(!message) return;
  const funding = validate('invFunding', 'pitch', 'Funding Needed');
  if(!funding) return;
  const timeframe = validate('invTimeframe', 'pitch', 'Timeframe');
  if(!timeframe) return;

  // Tab 3: Strategy
  const bizModel = validate('invBizModel', 'strategy', 'Business Model');
  if(!bizModel) return;
  const compAnalysis = validate('invCompAnalysis', 'strategy', 'Competition Analysis');
  if(!compAnalysis) return;
  const uvp = validate('invUVP', 'strategy', 'Unique Value Proposition');
  if(!uvp) return;

  // ── PREPARE PAYLOAD ────────────────────────────────────────────────────────
  const myStartup=(await api(`/api/startups?userId=${currentUser._id}&limit=1`)).startups?.[0];
  const payload = {
    investorId,
    startupId: activeContactStartup?.id || myStartup?._id,
    startupName: activeContactStartup?.name || myStartup?.name || currentUser.name,
    message,
    fundingGoal: Number(funding),
    communication: {
        method: activeCommType,
        availability: availability
    },
    pitchDetails: {
        timeframe,
        businessModel: bizModel,
        competition: compAnalysis,
        uvp: uvp
    },
    analysis: activeContactStartup?.analysis || myStartup?.aiAnalysis || {}
  };

  const res = await api('/api/contact/investor','POST', payload);
  if(res.error) return toast(res.error, 'error');
  
  $('contactInvBody').style.display = 'none';
  $('contactInvFooter').style.display = 'none';
  $('contactInvSuccess').style.display = 'block';
}

function openSchedCall(partnerId,partnerName){ activeScheduleWith={id:partnerId,name:partnerName}; openM('schedCallModal'); }

async function submitCall(){
  const dt=$('callDT')?.value, notes=$('callNotes')?.value, reason=$('callReason')?.value;
  if(!dt) return toast('Select date & time','warning');
  await api('/api/calls','POST',{participants:[currentUser._id,activeScheduleWith.id],scheduledAt:dt,reason,notes});
  toast('Call scheduled!','success'); closeM('schedCallModal'); $('callDT').value=''; $('callNotes').value='';
}

function openChatModal(partnerId,partnerName,partnerAvatar){
  const roomId=[currentUser._id,partnerId].sort().join('_');
  activeChat={roomId,partnerId,partnerName};
  $('chatTitle').textContent=`${partnerName}`; $('chatSubtitle').textContent='';
  $('startVideoBtn').style.display='inline-flex';
  $('chatMessages').innerHTML=''; socket.emit('join_room',roomId);
  api(`/api/messages/${roomId}`).then(msgs=>{ msgs.forEach(m=>appendMsg(m)); });
  openM('chatModal'); closeM('startupDetailModal');
}

function openChatVideo(partnerId,partnerName){ activeChat={...activeChat,partnerId,partnerName}; startVideoCall(); closeM('chatModal'); }

function appendMsg(msg){
  const isMe=msg.senderId===currentUser._id;
  const div=document.createElement('div'); div.style.display='flex'; div.style.flexDirection='column'; div.style.alignItems=isMe?'flex-end':'flex-start';
  div.innerHTML=`${!isMe?`<div class="msg-sender" style="margin-left:4px">${msg.senderName}</div>`:''}
    <div class="msg-bubble ${isMe?'mine':'other'}">${msg.content}</div>
    <div style="font-size:.68rem;color:#9ca3af;margin-top:2px">${timeAgo(msg.timestamp)}</div>`;
  $('chatMessages').appendChild(div); $('chatMessages').scrollTop=$('chatMessages').scrollHeight;
}

function sendMsg(){
  const content=$('chatInput')?.value.trim(); if(!content||!activeChat.roomId) return;
  socket.emit('send_message',{roomId:activeChat.roomId,senderId:currentUser._id,senderName:currentUser.name,content});
  $('chatInput').value='';
}

// ══════════════════════════════════════════════════════════════════════════════
// SUBMIT NEW STARTUP / IDEA
// ══════════════════════════════════════════════════════════════════════════════
async function submitStartup(){
  const name = $('nsName')?.value.trim();
  const desc = $('nsDesc')?.value.trim();

  if(!name || !desc) return toast('Name and description required','warning');

  // 🔥 NEW VALUES
  const teamSize = Number($('nsTeamSize')?.value) || 3;
  const founderExperience = Number($('nsFounderExp')?.value) || 2;

  const data = {
    name,
    description: desc,
    tagline: $('nsTagline')?.value.trim(),
    industry: $('nsIndustry')?.value,
    stage: $('nsStage')?.value,
    fundingGoal: Number($('nsFunding')?.value) || 100000,
    equityOffered: Number($('nsEquity')?.value) || 10,

    // 🔥 ADD THESE (IMPORTANT)
    teamSize,
    founderExperience
  };

  console.log("Sending Startup Data:", data); //  debug

  const res = await api('/api/startups','POST', data);

  if(res.error) return toast(res.error,'error');

  toast('Startup registered and analyzed!','success');
  closeM('addStartupModal');

  ['nsName','nsDesc','nsTagline','nsFunding','nsEquity','nsTeamSize','nsFounderExp']
    .forEach(id => { const el=$(id); if(el) el.value=''; });

  renderSection(currentRole,'overview');
}
async function submitIdea() {
  const title = $('niTitle')?.value.trim();
  const desc = $('niDesc')?.value.trim();

  if (!title || !desc)
    return toast('Title and description required', 'warning');

  const btn = document.querySelector('#addIdeaModal .btn-primary');

  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Posting...';
  }

  const res = await api('/api/ideas', 'POST', {
    title,
    description: desc,
    category: $('niCat')?.value,
    stage: $('niStage')?.value,
    fundingGoal: Number($('niFunding')?.value) || 100000,
    university: $('niUniv')?.value || ''
  });

  if (btn) {
    btn.disabled = false;
    btn.textContent = 'Post Idea →';
  }

  if (res.error) return toast(res.error, 'error');

  toast('Idea posted successfully!', 'success');

  closeM('addIdeaModal');

  ['niTitle','niDesc','niFunding','niUniv'].forEach(id => {
    const el = $(id);
    if (el) el.value = '';
  });

  renderSection(currentRole, 'myideas');
}

// ══════════════════════════════════════════════════════════════════════════════
// SHARED ANALYSIS HTML
// ══════════════════════════════════════════════════════════════════════════════
function fullAnalysisHTML(ai,proj,s){
  const p1=typeof proj.year1==='object'?proj.year1.revenue:proj.year1||0;
  const p2=typeof proj.year2==='object'?proj.year2.revenue:proj.year2||0;
  const p3=typeof proj.year3==='object'?proj.year3.revenue:proj.year3||0;
  return `
    <div class="card" style="margin-bottom:12px">
      <div style="font-weight:700;margin-bottom:10px"> NLP Summary</div>
      ${(ai.summary||[]).map(s=>`<p style="font-size:.88rem;color:#374151;margin-bottom:5px;padding-left:12px;border-left:3px solid var(--primary)">• ${s}</p>`).join('')}
    </div>
    <div class="card" style="margin-bottom:12px">
      <div style="font-weight:700;margin-bottom:8px"> TF-IDF Keywords</div>
      <div>${(ai.keywords||[]).map(k=>`<span class="kw-chip">${k}</span>`).join('')}</div>
    </div>
    <div class="card" style="margin-bottom:12px">
      <div style="font-weight:700;margin-bottom:10px">Financial Projections (ML)</div>
      <div class="proj-grid">
        <div class="proj-card"><div class="proj-year">Year 1</div><div class="proj-revenue">${fmt(p1)}</div></div>
        <div class="proj-card"><div class="proj-year">Year 2</div><div class="proj-revenue">${fmt(p2)}</div></div>
        <div class="proj-card"><div class="proj-year">Year 3</div><div class="proj-revenue">${fmt(p3)}</div></div>
      </div>
    </div>`;
}

// ══════════════════════════════════════════════════════════════════════════════
// HELPERS
// ══════════════════════════════════════════════════════════════════════════════
function openM(id){
  const el = document.getElementById(id);
  if(!el) return;
  el.classList.remove('hidden');
  el.style.display = 'flex';
}
function closeM(id) {
  const el = $(id);
  if(!el) return;
  el.classList.add('hidden');
  el.style.display = '';
}

document.querySelectorAll('.modal-overlay').forEach(o=>{ o.addEventListener('click',e=>{ if(e.target===o) o.classList.add('hidden'); }); });

function filterGrid(gridId,query){
  const q=query.toLowerCase(); $(gridId)?.querySelectorAll('.startup-card,.card').forEach(c=>{ c.style.display=c.textContent.toLowerCase().includes(q)?'':'none'; });
}

function filterStartupsByIndustry(val,gridId){
  const grid=$(gridId); if(!grid) return;
  grid.querySelectorAll('.startup-card').forEach(c=>{ c.style.display=(!val||c.textContent.toLowerCase().includes(val.toLowerCase()))?'':'none'; });
}

// ══════════════════════════════════════════════════════════════════════════════
// MATCHING UI
// ══════════════════════════════════════════════════════════════════════════════
async function openMatches(sid){
  const startup = await api(`/api/startups/${sid}`);
  const investors = await api('/api/users?type=investor');
  
  if(!startup._id || !investors) return toast('Could not load data for matching','error');
  
  const matches = MatchingService.matchInvestors(startup, investors);
  
  $('matchesModalSubtitle').textContent = `AI Matches for "${startup.name}" (${startup.aiAnalysis?.riskLevel} Risk, ${fmt(startup.fundingGoal)} goal)`;
  
  $('matchesList').innerHTML = (matches && matches.length) ? matches.map(m => `
    <div class="card card-hover" style="border-left: 4px solid var(--success)">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:10px">
        <div style="display:flex;align-items:center;gap:10px">
          <img src="${m.avatar || `https://api.dicebear.com/7.x/avataaars/svg?seed=${m.name}`}" class="avatar" style="width:40px;height:40px">
          <div>
            <div style="font-weight:700">${m.name}</div>
            <div style="font-size:.7rem;color:var(--success);font-weight:800">${Math.round(m.matchScore * 100)}% Match</div>
          </div>
        </div>
        <span class="badge ${riskCol(m.riskTolerance)}">${m.riskTolerance} Risk Inv.</span>
      </div>
      
      <div style="margin-bottom:10px">
        ${m.matchReasons.map(r => `<div style="font-size:.75rem;color:#4b5563;display:flex;align-items:center;gap:4px;margin-bottom:2px">
          <span style="color:var(--success)">✓</span> ${r}
        </div>`).join('')}
      </div>

      <div style="font-size:.75rem;color:#6b7280;margin-bottom:12px">
        <b>Investment Range:</b> ${fmt(m.investmentLimits?.min)} - ${fmt(m.investmentLimits?.max)}
      </div>

      <div style="display:flex;gap:6px">
        <button class="btn btn-primary btn-sm" style="flex:1" onclick="openContactInvByUser('${m._id}','${m.name}')">Contact</button>
        <button class="btn btn-outline btn-sm" onclick="openChatModal('${m._id}','${m.name}','')">Message</button>
      </div>
    </div>
  `).join('') : '<div style="grid-column:1/-1;text-align:center;padding:40px;color:#6b7280">No investors found that meet your requirements currently.</div>';
  
  openM('matchesModalOverlay');
}

// ══════════════════════════════════════════════════════════════════════════════
// INIT
// ══════════════════════════════════════════════════════════════════════════════
async function seedDemoUsers(){
  const demos=[{name:'Demo Student',email:'student@demo.com',password:'demo123',userType:'student'},{name:'Demo Investor',email:'investor@demo.com',password:'demo123',userType:'investor'},{name:'Demo Startup',email:'startup@demo.com',password:'demo123',userType:'startup'}];
  try{
    const existing = await api('/api/users');
    const emails = new Set((existing||[]).map(u => (u.email||'').toLowerCase()));
    for(const u of demos){
      if(emails.has((u.email||'').toLowerCase())) continue;
      await api('/api/auth/signup','POST',u);
    }
  }catch(e){}
}

function setupModalFallbackClicks(){
  document.addEventListener('click',(e)=>{
    const el = e.target.closest('[onclick]');
    if(!el) return;
    const handler = el.getAttribute('onclick') || '';
    const open = handler.match(/^\s*openM\(\s*['"]([^'"]+)['"]\s*\)\s*;?\s*$/);
    if(open){
      e.preventDefault();
      openM(open[1]);
      return;
    }
    const close = handler.match(/^\s*closeM\(\s*['"]([^'"]+)['"]\s*\)\s*;?\s*$/);
    if(close){
      e.preventDefault();
      closeM(close[1]);
      return;
    }
  }, true);
}

function normalizeModalOverlays(){
  // Some HTML sections are heavily nested; ensure overlays live under <body> and start hidden.
  document.querySelectorAll('.modal-overlay').forEach(o=>{
    if(o.parentElement !== document.body) document.body.appendChild(o);
    o.style.display = '';
    if(!o.classList.contains('hidden')) o.classList.add('hidden');
  });
}

window.addEventListener('DOMContentLoaded',async()=>{ normalizeModalOverlays(); setupModalFallbackClicks(); await seedDemoUsers(); checkSession(); });
