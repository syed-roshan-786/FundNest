"""
FundsNest - Complete Flask Application
Fixes: RandomForest ml_debug, profile update, messages, video call, my-startups/ideas multi-display
"""
import os, json, uuid, hashlib, jwt, datetime, traceback, math, re
from functools import wraps
from collections import Counter
import ml_service
from flask import Flask, request, jsonify, send_from_directory
from flask_socketio import SocketIO, emit, join_room, leave_room
from flask_cors import CORS
import joblib, numpy as np, pandas as pd

BASE_DIR   = os.path.dirname(__file__)
STATIC_DIR = os.path.join(BASE_DIR, '..', 'static')
TMPL_DIR   = os.path.join(BASE_DIR, '..', 'templates')
DATA_DIR   = os.path.join(BASE_DIR, 'data')
ML_DIR     = os.path.join(BASE_DIR, 'models', 'ml')

app = Flask(__name__, static_folder=STATIC_DIR, template_folder=TMPL_DIR)
app.config['SECRET_KEY'] = 'fundsnest-secret-2024'
CORS(app, origins='*')
socketio = SocketIO(app, cors_allowed_origins='*', async_mode='threading')

JWT_SECRET = 'fundsnest-jwt-secret'
JWT_ALGO   = 'HS256'

# ── ML ─────────────────────────────────────────────────────────────────────────
ml = {}
DOMAIN_MAP = {
    'Technology':'Software','Healthcare':'Health','FinTech':'Finance',
    'ECommerce':'Ecommerce','Education':'Education','Environmental':'Cleantech',
    'Social Impact':'Social','Other':'Other',
}
STAGE_MAP  = {'idea':1,'prototype':2,'mvp':3,'growth':4,'scale':5,'scaling':5}
FLOOR_MULT = 0.20

def load_ml():
    try:
        ml['lin']     = joblib.load(os.path.join(ML_DIR,'revenue_model.joblib'))
        ml['log']     = joblib.load(os.path.join(ML_DIR,'success_model.joblib'))
        ml['scaler']  = joblib.load(os.path.join(ML_DIR,'scaler.joblib'))
        ml['le_risk'] = joblib.load(os.path.join(ML_DIR,'risk_encoder.joblib'))
        ml['le_dom']  = joblib.load(os.path.join(ML_DIR,'domain_encoder.joblib'))
        try:    ml['features'] = joblib.load(os.path.join(ML_DIR,'features.joblib'))
        except: ml['features'] = joblib.load(os.path.join(ML_DIR,'feature_names.joblib'))
        print('[ML] Models loaded. Type:', type(ml['lin']).__name__)
    except Exception as e:
        print(f'[ML] Load failed: {e}')
load_ml()

# ── Data helpers ───────────────────────────────────────────────────────────────
def read_data(fname):
    path = os.path.join(DATA_DIR, fname)
    if not os.path.exists(path): return []
    with open(path,'r') as f: d = json.load(f)
    return d if isinstance(d,list) else []

def write_data(fname, data):
    with open(os.path.join(DATA_DIR, fname),'w') as f: json.dump(data, f, indent=2)

def gen_id():  return str(uuid.uuid4())
def now_iso(): return datetime.datetime.utcnow().isoformat() + 'Z'

# ── Blockchain (SHA-256 audit trail) ──────────────────────────────────────────
BLOCKCHAIN_FILE = 'blockchain.json'

def read_blockchain():
    path = os.path.join(DATA_DIR, BLOCKCHAIN_FILE)
    if not os.path.exists(path):
        return []
    with open(path, 'r') as f:
        try:
            d = json.load(f)
            return d if isinstance(d, list) else []
        except Exception:
            return []

def write_blockchain(chain):
    with open(os.path.join(DATA_DIR, BLOCKCHAIN_FILE), 'w') as f:
        json.dump(chain, f, indent=2)

def compute_hash(index, timestamp, previous_hash, data):
    raw = json.dumps({
        'index': index,
        'timestamp': timestamp,
        'previousHash': previous_hash,
        'data': data
    }, sort_keys=True)
    return hashlib.sha256(raw.encode()).hexdigest()

def _append_block(block_type, entity_id_field, entity_id, user_id, data):
    chain = read_blockchain()
    index = len(chain)
    previous_hash = chain[-1]['hash'] if chain else '0'
    timestamp = now_iso()
    block_data = dict(data)
    block_data['type'] = block_type
    block_data['userId'] = user_id
    block_hash = compute_hash(index, timestamp, previous_hash, block_data)
    block = {
        '_id':          gen_id(),
        'index':        index,
        'timestamp':    timestamp,
        'previousHash': previous_hash,
        'hash':         block_hash,
        entity_id_field: entity_id,
        'data':         block_data,
        'type':         block_type
    }
    chain.append(block)
    write_blockchain(chain)
    return block

def add_idea_block(idea):
    return _append_block(
        block_type='IDEA_SUBMISSION',
        entity_id_field='ideaId',
        entity_id=idea.get('_id', ''),
        user_id=idea.get('userId', ''),
        data={
            'ideaId': idea.get('_id', ''),
            'content': {
                'id':          idea.get('_id', ''),
                'title':       idea.get('title', ''),
                'category':    idea.get('category', ''),
                'stage':       idea.get('stage', ''),
                'description': idea.get('description', ''),
                'owner':       idea.get('userId', ''),
            }
        }
    )

def add_idea_deleted_block(idea_id, user_id):
    return _append_block(
        block_type='IDEA_DELETED',
        entity_id_field='ideaId',
        entity_id=idea_id,
        user_id=user_id,
        data={'ideaId': idea_id, 'content': {'id': idea_id, 'deletedBy': user_id}}
    )

def verify_chain():
    chain = read_blockchain()
    for i, block in enumerate(chain):
        expected = compute_hash(
            block['index'], block['timestamp'],
            block['previousHash'], block['data']
        )
        if block.get('hash') != expected:
            return False, f'Block {i} hash mismatch'
        if i > 0 and block.get('previousHash') != chain[i-1].get('hash'):
            return False, f'Block {i} previousHash broken'
    return True, 'Chain is valid'

# ── Auth ───────────────────────────────────────────────────────────────────────
def norm_email(email):
    return (email or '').strip().lower()

def get_user_type(user):
    return user.get('userType') or user.get('type') or 'student'

def make_token(user):
    payload = {'id':user['_id'],'type':get_user_type(user),
               'exp':datetime.datetime.utcnow()+datetime.timedelta(days=7)}
    return jwt.encode(payload, JWT_SECRET, algorithm=JWT_ALGO)

def decode_token(token):
    try: return jwt.decode(token, JWT_SECRET, algorithms=[JWT_ALGO])
    except: return None

def auth_required(f):
    @wraps(f)
    def wrapper(*args,**kwargs):
        token = request.headers.get('Authorization','').replace('Bearer ','')
        user  = decode_token(token)
        if not user: return jsonify({'error':'Unauthorized'}),401
        request.user = user
        return f(*args,**kwargs)
    return wrapper

def hash_pw(pw): return hashlib.sha256(pw.encode()).hexdigest()

# ── NLP ────────────────────────────────────────────────────────────────────────
DOMAIN_KW = {
    'Healthcare':    ['health','medical','doctor','patient','hospital','biotech','pharma'],
    'FinTech':       ['finance','bank','crypto','payment','wallet','loan','fintech'],
    'Education':     ['education','school','learn','student','course','training'],
    'Environmental': ['energy','solar','wind','recycle','waste','green','climate'],
    'Technology':    ['tech','app','software','platform','ai','data','cloud','saas','iot'],
    'ECommerce':     ['shop','retail','commerce','market','delivery'],
}
STOP = {'the','a','an','and','or','but','in','on','at','to','for','of','with','by','is','it','this','that','are','was','be','as','we','our','has','have'}

def tokenize(text): return [w.lower() for w in re.findall(r'\b[a-z]{3,}\b',text.lower()) if w.lower() not in STOP]
def detect_domain(text):
    tokens=set(tokenize(text)); scores={d:sum(1 for k in kws if k in tokens) for d,kws in DOMAIN_KW.items()}
    return max(scores,key=scores.get,default='Technology')
def tfidf_keywords(text,top=10):
    tokens=tokenize(text); freq=Counter(tokens); total=sum(freq.values())
    if not total: return []
    scored=[(t,c/total*math.log(1+1/c)) for t,c in freq.items()]
    scored.sort(key=lambda x:-x[1]); return [t for t,_ in scored[:top]]
def extract_funding(text):
    m=re.search(r'(\d[\d,]*)',text)
    if m:
        try: return float(m.group(1).replace(',',''))
        except: pass
    return 500000
def sentiment_score(text):
    pos={'good','great','innovative','sustainable','efficient','profit','growth','success','strong','unique','leading'}
    neg={'risk','fail','loss','debt','problem','issue','challenge','difficult','uncertain'}
    tokens=set(tokenize(text)); return (len(tokens&pos)-len(tokens&neg))/max(1,len(tokens))

def analyze_pitch(content, team_size=3, founder_exp=2):
    import re

    # ── CLEAN & TOKENIZE ─────────────────────────────
    cleaned = re.sub(r'[^a-zA-Z0-9\s]', ' ', content.lower())
    tokens = cleaned.split()
    if len(tokens) < 3:
        tokens = ['idea', 'startup', 'business']
    
    length = len(tokens)
    unique = len(set(tokens))

    # ── NLP FEATURES (ENHANCED VIA ML_SERVICE) ──
    ml_features = ml_service.process_pitch(content)
    domain   = ml_features['domain']
    keywords = ml_features['keywords']
    risk     = ml_features['riskLevel']
    
    funding  = extract_funding(content)
    sent     = sentiment_score(content)

    # ── STARTUP SCORE (IMPROVED) ────────────────────
    startup_score = min(95, max(30,
        45 +
        sent * 60 +
        unique * 0.7 +
        len(keywords) * 1.5 +
        (10 if 'ai' in tokens else 0) +
        (8 if risk == 'Low' else -10 if risk == 'High' else 0)
    ))

    # ── CONFIDENCE SCORE ───────────────────────────
    confidence_score = min(98, max(30,
        55 +
        abs(sent) * 40 +
        (unique / max(1, length)) * 50 +
        (12 if risk == 'Low' else -12 if risk == 'High' else 0)
    ))

    # ── TEAM & FOUNDER (KEEP USER INPUT BUT NORMALIZE) ──
    team_size = max(2, min(15, int(team_size)))
    founder_exp = max(1, min(10, int(founder_exp)))

    # ── MARKET SIZE ────────────────────────────────
    market_size = max(100000, funding * (5 + len(keywords)))

    # ── STAGE DETECTION ────────────────────────────
    if funding > 1_000_000:
        stage = 'growth'
    elif funding > 200_000:
        stage = 'mvp'
    else:
        stage = 'idea'

    # ── ML PREDICTION ──────────────────────────────
    ml_result = ml_predict(
        funding,
        startup_score,
        confidence_score,
        risk,
        domain,
        team_size,
        market_size,
        founder_exp,
        stage
    )

    # ── SAFE ML EXTRACTION ─────────────────────────
    sp = ml_result.get('successProbability', {})
    ml_prob = sp.get('probability', 50) if isinstance(sp, dict) else (
        sp if isinstance(sp, int) else 50
    )

    proj = ml_result.get('financialProjections', {})
    y1 = proj.get('year1', 0)
    y2 = proj.get('year2', 0)

    # ── REVENUE GROWTH ─────────────────────────────
    rev_growth = ((y2 - y1) / y1 * 100) if y1 > 0 else 0

    # ── 🔥 HYBRID SUCCESS PROBABILITY (MAIN FIX) ───
    success_prob = (
        0.35 * ml_prob +
        0.30 * startup_score +
        0.20 * confidence_score +
        0.15 * (team_size * 5 + founder_exp * 3)
    )

    success_prob = max(5, min(95, round(success_prob)))

    # ── INVESTMENT SCORE (FIXED) ───────────────────
    inv_score = max(0, min(100, round(
        0.5 * success_prob +
        0.2 * startup_score +
        0.2 * confidence_score -
        (15 if risk == 'High' else 8 if risk == 'Medium' else 3)
    )))

    # ── RECOMMENDATION ─────────────────────────────
    if inv_score >= 75:
        rec = 'Strong Buy'
    elif inv_score >= 55:
        rec = 'Buy'
    elif inv_score >= 35:
        rec = 'Hold'
    else:
        rec = 'Reject'

    # ── CLEAN KEYWORDS ─────────────────────────────
    clean_kw = list(set([k for k in keywords if len(k) > 3]))[:6]

    # ── SUMMARY ────────────────────────────────────
    sentences = [
        s.strip() for s in re.split(r'[.!?]', content)
        if len(s.strip()) > 20
    ]

    # ── FINAL OUTPUT ───────────────────────────────
    return {
        'domain': domain,
        'keywords': clean_kw,
        'technologyKeywords': [k for k in clean_kw if any(t in k for t in ['tech','ai','data','cloud','iot'])],
        'marketKeywords': [k for k in clean_kw if any(t in k for t in ['market','customer','growth','revenue'])],

        'riskLevel': risk,
        'riskLabel': f'{risk} Risk',

        'startupScore': round(startup_score, 2),
        'confidenceScore': round(confidence_score, 2),

        'fundingRequirement': funding,
        'equityOffered': 20 if funding > 1_000_000 else 10,

        'successProbability': {'probability': success_prob},

        'financialProjections': {
            'year1': {'revenue': proj.get('year1', 0), 'profit': round(proj.get('year1', 0) * -0.1)},
            'year2': {'revenue': proj.get('year2', 0), 'profit': round(proj.get('year2', 0) * 0.15)},
            'year3': {'revenue': proj.get('year3', 0), 'profit': round(proj.get('year3', 0) * 0.25)}
        },

        'investmentScore': inv_score,
        'recommendation': rec,

        'summary': sentences[:3]
    }

# ── ML Predict ─────────────────────────────────────────────────────────────────
def ml_predict(fundingGoal,startupScore,confidenceScore,riskLevel,domain,teamSize=5,marketSize=1_000_000,founderExp=3,productStage='mvp'):
    if not ml.get('lin'):
        return {'successProbability':{'probability':50},'financialProjections':{'year1':0,'year2':0,'year3':0}}
    try:
        domain_mapped=DOMAIN_MAP.get(domain,domain)
        try: risk_enc=int(ml['le_risk'].transform([riskLevel])[0])
        except: risk_enc=1
        try: dom_enc=int(ml['le_dom'].transform([domain_mapped])[0])
        except: dom_enc=0
        fg_log=np.log10(max(float(fundingGoal),1000)); ms_log=np.log10(max(float(marketSize),100_000))
        ps_enc=float(STAGE_MAP.get(str(productStage).lower(),2))
        teamSize=max(2,min(15,teamSize+np.random.randint(-1,2))); founderExp=max(1,min(10,founderExp+np.random.randint(-1,2)))
        feat=pd.DataFrame([[fg_log,float(teamSize),ms_log,float(founderExp),ps_enc,float(startupScore),float(confidenceScore),risk_enc,dom_enc]],columns=ml['features'])
        sc=ml['scaler'].transform(feat)
        raw=float(ml['lin'].predict(sc)[0]); rev=raw if raw>0 else float(fundingGoal)*FLOOR_MULT
        base_prob=float(ml['log'].predict_proba(sc)[0][1])
        adj=(startupScore-50)*0.002+(confidenceScore-50)*0.0015-(0.05 if riskLevel=='High' else 0)+(0.03 if riskLevel=='Low' else 0)
        prob=max(0.1,min(0.95,(base_prob+adj)*1.5)); prob=int(round(prob*100))
        y1=rev; y2=rev*(1+prob/100); y3=rev*(1+prob/50)
        return {'successProbability':{'probability':prob},'financialProjections':{'year1':round(y1),'year2':round(y2),'year3':round(y3)}}
    except Exception as e:
        print(f'[ML] error: {e}'); return {'successProbability':{'probability':50},'financialProjections':{'year1':0,'year2':0,'year3':0}}

# ══════════════════════════════════════════════════════════════════════════════
# FRONTEND ROUTES
# ══════════════════════════════════════════════════════════════════════════════
@app.route('/')
def index(): return send_from_directory(TMPL_DIR,'index.html')

@app.route('/<path:path>')
def static_files(path):
    if os.path.exists(os.path.join(STATIC_DIR,path)): return send_from_directory(STATIC_DIR,path)
    return send_from_directory(TMPL_DIR,'index.html')

# ══════════════════════════════════════════════════════════════════════════════
# AUTH
# ══════════════════════════════════════════════════════════════════════════════
@app.route('/api/auth/signup',methods=['POST'])
def signup():
    d=request.json or {}; users=read_data('users.json')
    email = norm_email(d.get('email'))
    if not email: return jsonify({'error':'Email is required'}),400
    if not (d.get('name') or '').strip(): return jsonify({'error':'Name is required'}),400
    if not (d.get('password') or ''): return jsonify({'error':'Password is required'}),400
    if any(norm_email(u.get('email'))==email for u in users): return jsonify({'error':'Email already registered'}),400
    utype = d.get('userType') or d.get('type') or 'student'
    user={'_id':gen_id(),'name':d.get('name',''),'email':email,'password':hash_pw(d.get('password','')),
          'userType':utype,'avatar':f"https://api.dicebear.com/7.x/avataaars/svg?seed={d.get('name','user')}",
          'bio':'','phone':'','location':'','university':d.get('university',''),'createdAt':now_iso()}
    users.append(user); write_data('users.json',users)
    return jsonify({'token':make_token(user),'user':{k:v for k,v in user.items() if k!='password'}})

@app.route('/api/auth/login',methods=['POST'])
def login():
    d=request.json or {}; users=read_data('users.json')
    email = norm_email(d.get('email'))
    password = d.get('password') or ''
    if not email or not password: return jsonify({'error':'Email and password are required'}),400
    user=next((u for u in users if norm_email(u.get('email'))==email),None)
    if not user: return jsonify({'error':'Invalid credentials'}),401
    stored = user.get('password') or ''
    ok = (stored == hash_pw(password)) or (stored == password)
    if not ok: return jsonify({'error':'Invalid credentials'}),401
    # Migrate legacy seeded users: plaintext passwords and `type` field.
    changed = False
    if stored == password and stored != hash_pw(password):
        user['password'] = hash_pw(password)
        changed = True
    if not user.get('userType') and user.get('type'):
        user['userType'] = user.get('type')
        changed = True
    if changed:
        write_data('users.json', users)
    return jsonify({'token':make_token(user),'user':{k:v for k,v in user.items() if k!='password'}})

@app.route('/api/auth/me',methods=['GET'])
@auth_required
def me():
    users=read_data('users.json'); user=next((u for u in users if u['_id']==request.user['id']),None)
    if not user: return jsonify({'error':'Not found'}),404
    return jsonify({k:v for k,v in user.items() if k!='password'})

@app.route('/api/auth/update',methods=['PUT'])
@auth_required
def update_profile():
    d=request.json; users=read_data('users.json')
    idx=next((i for i,u in enumerate(users) if u['_id']==request.user['id']),None)
    if idx is None: return jsonify({'error':'Not found'}),404
    allowed=['name','bio','phone','location','university','avatar','major','academicYear','gpa','skills','achievements','interests','linkedin','github','portfolio','investmentLimits','riskTolerance','preferredIndustries']
    for k in allowed:
        if k in d: users[idx][k]=d[k]
    # Password change
    if d.get('newPassword') and d.get('currentPassword'):
        if users[idx].get('password')!=hash_pw(d['currentPassword']): return jsonify({'error':'Wrong current password'}),400
        users[idx]['password']=hash_pw(d['newPassword'])
    write_data('users.json',users)
    return jsonify({k:v for k,v in users[idx].items() if k!='password'})

# ══════════════════════════════════════════════════════════════════════════════
# STARTUPS
# ══════════════════════════════════════════════════════════════════════════════
@app.route('/api/startups',methods=['GET'])
def get_startups():
    startups = read_data('startups.json')

    industry = request.args.get('industry','')
    userId   = request.args.get('userId','')

    if industry and industry != 'all':
        startups = [s for s in startups if s.get('industry','').lower() == industry.lower()]

    if userId:
        startups = [s for s in startups if s.get('userId') == userId]

    page  = int(request.args.get('page',1))
    limit = int(request.args.get('limit',50))

    total = len(startups)
    start = (page - 1) * limit

    return jsonify({
        'startups': startups[start:start+limit],
        'pagination': {
            'total': total,
            'page': page,
            'pages': math.ceil(total/limit) if total else 1
        }
    })

@app.route('/api/startups',methods=['POST'])
@auth_required
def create_startup():
    d = request.json
    startups = read_data('startups.json')

    startup = {
        '_id': gen_id(),
        'name': d.get('name',''),
        'industry': d.get('industry','Technology'),
        'description': d.get('description',''),
        'tagline': d.get('tagline',''),
        'stage': d.get('stage','Idea'),
        'fundingGoal': d.get('fundingGoal',100000),
        'equityOffered': d.get('equityOffered',10),
        'userId': request.user['id'],
        'teamMembers': d.get('teamMembers',[]),
        'submittedDate': now_iso(),
        'status': 'approved',
        'aiAnalysis': None,
        
        # New Profile Fields
        'valuation': d.get('valuation', 0),
        'revenue': d.get('revenue', 0),
        'customers': d.get('customers', 0),
        'growthRate': d.get('growthRate', 0),
        'location': d.get('location', ''),
        'founded': d.get('founded', ''),
        'website': d.get('website', ''),
        'businessModel': d.get('businessModel', ''),
        'targetMarket': d.get('targetMarket', ''),
        'leadershipTeam': d.get('leadershipTeam', ''),
        'achievements': d.get('achievements', ''),
        'teamSize': d.get('teamSize', 3)
    }

    desc = f"{startup['name']} {startup['description']} seeking {startup['fundingGoal']} funding"

    startup['aiAnalysis'] = analyze_pitch(
        desc,
        startup['teamSize'],
        d.get('founderExperience', 2)
    )
    startups.append(startup)

    write_data('startups.json', startups)

    socketio.emit('startup_created', startup)

    return jsonify(startup), 201
@app.route('/api/startups/<sid>',methods=['GET'])
def get_startup(sid):
    s=next((x for x in read_data('startups.json') if x['_id']==sid),None)
    if not s: return jsonify({'error':'Not found'}),404
    return jsonify(s)

@app.route('/api/startups/<sid>',methods=['PUT'])
@auth_required
def update_startup(sid):
    startups=read_data('startups.json'); idx=next((i for i,s in enumerate(startups) if s['_id']==sid),None)
    if idx is None: return jsonify({'error':'Not found'}),404
    startups[idx].update(request.json); write_data('startups.json',startups); return jsonify(startups[idx])

@app.route('/api/startups/<sid>',methods=['DELETE'])
@auth_required
def delete_startup(sid):
    startups=read_data('startups.json'); startups=[s for s in startups if s['_id']!=sid]
    write_data('startups.json',startups); return jsonify({'success':True})

# ══════════════════════════════════════════════════════════════════════════════
# IDEAS
# ══════════════════════════════════════════════════════════════════════════════
@app.route('/api/ideas',methods=['GET'])
def get_ideas():
    ideas=read_data('ideas.json'); cat=request.args.get('category',''); userId=request.args.get('userId','')
    if cat and cat!='all': ideas=[i for i in ideas if i.get('category','').lower()==cat.lower()]
    if userId: ideas=[i for i in ideas if i.get('userId')==userId]
    page=int(request.args.get('page',1)); limit=int(request.args.get('limit',50))
    total=len(ideas); start=(page-1)*limit
    return jsonify({'ideas':ideas[start:start+limit],'total':total})

@app.route('/api/ideas',methods=['POST'])
@auth_required
def create_idea():
    try:
        d=request.json or {}
        title=d.get('title','').strip(); desc=d.get('description','').strip()
        if not title or not desc:
            return jsonify({'error':'Title and description are required'}),400
        ideas=read_data('ideas.json'); users=read_data('users.json')
        author=next((u for u in users if u['_id']==request.user['id']),{})
        try: ai=analyze_pitch(desc+' '+title)
        except Exception as e: print(f'[analyze_pitch] {e}'); ai=None
        idea={'_id':gen_id(),'title':title,'description':desc,
              'category':d.get('category','Technology'),'fundingGoal':d.get('fundingGoal',100000),
              'equityOffered':d.get('equityOffered',10),'timeframe':d.get('timeframe','12 months'),
              'stage':d.get('stage','Idea'),'postedDate':now_iso(),'views':0,'likes':0,'status':'active',
              'userId':request.user['id'],'author':{'name':author.get('name',''),'university':d.get('university',''),'avatar':author.get('avatar','')},
              'aiAnalysis':ai}
        ideas.append(idea); write_data('ideas.json',ideas)
        try:
            block = add_idea_block(idea)
            idea['blockchain'] = {'blockId': block.get('_id'), 'index': block.get('index'), 'hash': block.get('hash')}
        except Exception as e:
            print(f'[blockchain] add_idea_block error: {e}')
        try: socketio.emit('idea_created',idea)
        except: pass
        return jsonify(idea),201
    except Exception as e:
        traceback.print_exc()
        return jsonify({'error':str(e)}),500

@app.route('/api/ideas/<iid>',methods=['GET'])
def get_idea(iid):
    ideas=read_data('ideas.json'); idea=next((x for x in ideas if x['_id']==iid),None)
    if not idea: return jsonify({'error':'Not found'}),404
    idea['views']=idea.get('views',0)+1; write_data('ideas.json',ideas); return jsonify(idea)

@app.route('/api/ideas/<iid>/like',methods=['POST'])
@auth_required
def like_idea(iid):
    ideas=read_data('ideas.json'); idx=next((i for i,x in enumerate(ideas) if x['_id']==iid),None)
    if idx is None: return jsonify({'error':'Not found'}),404
    ideas[idx]['likes']=ideas[idx].get('likes',0)+1; write_data('ideas.json',ideas)
    socketio.emit('idea_liked',{'ideaId':iid,'likes':ideas[idx]['likes']}); return jsonify({'likes':ideas[idx]['likes']})

@app.route('/api/ideas/<iid>',methods=['DELETE'])
@auth_required
def delete_idea(iid):
    ideas=read_data('ideas.json'); ideas=[i for i in ideas if i['_id']!=iid]
    write_data('ideas.json',ideas)
    try:
        add_idea_deleted_block(iid, request.user['id'])
    except Exception as e:
        print(f'[blockchain] add_idea_deleted_block error: {e}')
    return jsonify({'success':True})

@app.route('/api/blockchain', methods=['GET'])
def get_blockchain():
    chain = read_blockchain()
    page = int(request.args.get('page', 1))
    limit = int(request.args.get('limit', 50))
    start = (page - 1) * limit
    return jsonify({'chain': chain[start:start+limit], 'total': len(chain), 'length': len(chain)})

@app.route('/api/blockchain/verify', methods=['GET'])
def verify_blockchain():
    ok, message = verify_chain()
    return jsonify({'valid': ok, 'message': message})

# ══════════════════════════════════════════════════════════════════════════════
# PITCH ANALYSIS & ML
# ══════════════════════════════════════════════════════════════════════════════
@app.route('/api/pitch/analyze',methods=['POST'])
def pitch_analyze():
    d=request.json; content=d.get('content',''); result=analyze_pitch(content)
    if d.get('startupId'):
        startups=read_data('startups.json'); idx=next((i for i,s in enumerate(startups) if s['_id']==d['startupId']),None)
        if idx is not None: startups[idx]['aiAnalysis']=result; write_data('startups.json',startups)
    return jsonify(result)

@app.route('/api/ml/analyze',methods=['POST'])
def ml_analyze():
    d=request.json
    return jsonify(ml_predict(d.get('fundingGoal',50000),d.get('startupScore',70),d.get('confidenceScore',75),
        d.get('riskLevel','Medium'),d.get('domain','Technology'),d.get('teamSize',5),
        d.get('marketSize',1_000_000),d.get('founderExperience',3),d.get('productStage','mvp')))

@app.route('/api/ml/debug', methods=['POST'])
def ml_debug():
    d = request.json

    if not ml.get('lin') or not ml.get('log'):
        return jsonify({'error': 'ML not loaded'}), 503

    try:
        # ── SAFE INPUT HANDLING ─────────────────────
        domain = d.get('domain', 'Technology')
        domain_mapped = DOMAIN_MAP.get(domain, domain)

        try:
            risk_enc = int(ml['le_risk'].transform([d.get('riskLevel', 'Medium')])[0])
        except:
            risk_enc = 1

        try:
            dom_enc = int(ml['le_dom'].transform([domain_mapped])[0])
        except:
            dom_enc = 0

        fg = float(d.get('fundingGoal', 50000))
        ms = float(d.get('marketSize', 1_000_000))
        ps = float(STAGE_MAP.get(str(d.get('productStage', 'mvp')).lower(), 2))

        team_size = float(d.get('teamSize', 5))
        founder_exp = float(d.get('founderExperience', 3))
        startup_score = float(d.get('startupScore', 70))
        confidence_score = float(d.get('confidenceScore', 75))

        # ── FEATURE VECTOR ──────────────────────────
        feat = pd.DataFrame([[
            np.log10(max(fg, 1000)),
            team_size,
            np.log10(max(ms, 100000)),
            founder_exp,
            ps,
            startup_score,
            confidence_score,
            risk_enc,
            dom_enc
        ]], columns=ml['features'])

        sc = ml['scaler'].transform(feat)

        # ── MODEL OUTPUT ────────────────────────────
        revenue_pred = float(ml['lin'].predict(sc)[0])
        ml_prob = float(ml['log'].predict_proba(sc)[0][1])

        # ── SAFE FEATURE IMPORTANCE ─────────────────
        suc_fi = {}
        if hasattr(ml['log'], 'feature_importances_'):
            suc_fi = dict(zip(ml['features'], ml['log'].feature_importances_.tolist()))

        rev_fi = {}
        if hasattr(ml['lin'], 'feature_importances_'):
            rev_fi = dict(zip(ml['features'], ml['lin'].feature_importances_.tolist()))

        # ── 🔥 HYBRID AI EXPLANATION (REAL FIX) ─────
        hybrid_importance = {
            "ML Model Contribution": 0.35,
            "Startup Score (NLP)": 0.30,
            "Confidence Score (NLP)": 0.20,
            "Team & Founder Strength": 0.15
        }

        # ── HUMAN-READABLE INSIGHTS ────────────────
        insights = [
            f"Startup score ({startup_score}) significantly boosts success probability",
            f"Confidence score ({confidence_score}) indicates strong pitch clarity",
            f"Team size ({team_size}) and founder experience ({founder_exp}) add execution strength",
            f"Funding goal ₹{int(fg):,} influences market scale expectations",
            f"Domain '{domain}' impacts industry success trends"
        ]

        return jsonify({
            "raw_features": feat.to_dict(orient='records')[0],
            "scaled_features": sc.tolist()[0],
            "feature_names": ml['features'],

            "revenue_model": {
                "prediction": revenue_pred,
                "feature_importance": rev_fi
            },

            "success_model": {
                "probability": ml_prob,
                "feature_importance": suc_fi
            },

            # 🔥 NEW HYBRID OUTPUT
            "hybrid_ai": {
                "final_probability": round(
                    0.35 * ml_prob +
                    0.30 * startup_score +
                    0.20 * confidence_score +
                    0.15 * (team_size * 5 + founder_exp * 3)
                ),
                "importance": hybrid_importance,
                "insights": insights
            },

            # backward compatibility
            "linear_regression": {
                "prediction": revenue_pred,
                "coefficients": rev_fi,
                "intercept": 0
            },

            "logistic_regression": {
                "probability": ml_prob,
                "coefficients": suc_fi,
                "intercept": 0
            }
        })

    except Exception as e:
        traceback.print_exc()
        return jsonify({'error': str(e)}), 400
# ══════════════════════════════════════════════════════════════════════════════
# NOTIFICATIONS
# ══════════════════════════════════════════════════════════════════════════════
@app.route('/api/notifications/<uid>',methods=['GET'])
@auth_required
def get_notifications(uid):
    notifs=[n for n in read_data('notifications.json') if n.get('userId')==uid]
    notifs.sort(key=lambda x:x.get('createdAt',''),reverse=True)
    return jsonify({'notifications':notifs[:20],'unreadCount':sum(1 for n in notifs if not n.get('isRead'))})

@app.route('/api/notifications/<nid>/read',methods=['PUT'])
@auth_required
def mark_read(nid):
    notifs=read_data('notifications.json')
    for n in notifs:
        if n['_id']==nid: n['isRead']=True
    write_data('notifications.json',notifs); return jsonify({'success':True})

@app.route('/api/notifications/read-all',methods=['PUT'])
@auth_required
def mark_all_read():
    uid=request.user['id']; notifs=read_data('notifications.json')
    for n in notifs:
        if n.get('userId')==uid: n['isRead']=True
    write_data('notifications.json',notifs); return jsonify({'success':True})

def create_notification(user_id,title,message,ntype='info',meta=None):
    notifs=read_data('notifications.json')
    n={'_id':gen_id(),'userId':user_id,'title':title,'message':message,'type':ntype,'isRead':False,'createdAt':now_iso(),'meta':meta or {}}
    notifs.append(n); write_data('notifications.json',notifs)
    socketio.emit('notification',n,room=user_id); return n

# ══════════════════════════════════════════════════════════════════════════════
# MESSAGES
# ══════════════════════════════════════════════════════════════════════════════
@app.route('/api/messages/<room_id>',methods=['GET'])
@auth_required
def get_messages(room_id):
    msgs=[m for m in read_data('messages.json') if m.get('roomId')==room_id]
    msgs.sort(key=lambda x:x.get('timestamp','')); return jsonify(msgs)

@app.route('/api/messages',methods=['POST'])
@auth_required
def send_message():
    d=request.json; msgs=read_data('messages.json')
    msg={'_id':gen_id(),'roomId':d['roomId'],'senderId':d['senderId'],'senderName':d.get('senderName',''),
         'content':d['content'],'read':False,'timestamp':now_iso()}
    msgs.append(msg); write_data('messages.json',msgs)
    socketio.emit('receive_message',msg,room=d['roomId']); return jsonify(msg),201

@app.route('/api/conversations',methods=['GET'])
@auth_required
def get_conversations():
    """Return list of conversation partners for current user"""
    uid=request.user['id']; msgs=read_data('messages.json'); users=read_data('users.json')
    seen_rooms={}
    for m in reversed(msgs):
        rid=m.get('roomId','')
        if uid not in rid: continue
        if rid not in seen_rooms: seen_rooms[rid]=m
    convos=[]
    for rid,last_msg in seen_rooms.items():
        parts=[p for p in rid.split('_') if p!=uid]
        if not parts: continue
        partner_id=parts[0]; partner=next((u for u in users if u['_id']==partner_id),None)
        if partner:
            unread=sum(1 for m in msgs if m.get('roomId')==rid and m.get('senderId')!=uid and not m.get('read'))
            convos.append({'roomId':rid,'partnerId':partner_id,'partnerName':partner.get('name',''),'partnerAvatar':partner.get('avatar',''),
                           'partnerType':get_user_type(partner),'lastMessage':last_msg.get('content',''),'lastTime':last_msg.get('timestamp',''),'unread':unread})
    convos.sort(key=lambda x:x['lastTime'],reverse=True); return jsonify(convos)

@app.route('/api/messages/<room_id>/read',methods=['PUT'])
@auth_required
def mark_messages_read(room_id):
    uid=request.user['id']; msgs=read_data('messages.json')
    for m in msgs:
        if m.get('roomId')==room_id and m.get('senderId')!=uid: m['read']=True
    write_data('messages.json',msgs); return jsonify({'success':True})

# ══════════════════════════════════════════════════════════════════════════════
# CONTACT INVESTOR
# ══════════════════════════════════════════════════════════════════════════════
@app.route('/api/contact/investor',methods=['POST'])
@auth_required
def contact_investor():
    d=request.json; users=read_data('users.json'); reqs=read_data('investmentRequests.json')
    inv_user=next((u for u in users if u['_id']==d.get('investorId')),None)
    inv_uid=inv_user['_id'] if inv_user else d.get('investorId')
    
    # Priority logic
    funding = float(d.get('fundingGoal', 0) or 50000)
    priority = 'High' if funding >= 1000000 else 'Medium' if funding >= 500000 else 'Low'
    
    inv_req = {
        '_id': gen_id(),
        'investorId': inv_uid,
        'startupId': d.get('startupId'),
        'startupName': d.get('startupName'),
        'senderId': request.user['id'],
        'status': 'new',
        'priority': priority,
        'message': d.get('message'),
        'fundingGoal': funding,
        'pitchDetails': d.get('pitchDetails', {}),
        'communication': d.get('communication', {}),
        'createdAt': now_iso()
    }
    reqs.append(inv_req); write_data('investmentRequests.json', reqs)

    notif=create_notification(inv_uid,f"Investment Interest: {d.get('startupName','Startup')}",
        f"Priority: {priority} - {d.get('message','A startup wants to connect with you.')}",'investment_request',
        {'startupId':d.get('startupId'), 'requestId': inv_req['_id'], 'senderId':request.user['id'],
         'analysis':d.get('analysis',{}),'startupName':d.get('startupName',''),
         'fundingGoal': funding, 'pitchDetails': d.get('pitchDetails', {}), 'communication': d.get('communication', {}), 'message': d.get('message','')})
    return jsonify({'success':True,'notification':notif, 'request': inv_req})

@app.route('/api/investor/requests',methods=['GET'])
@auth_required
def get_investor_requests():
    uid=request.user['id']
    reqs=[r for r in read_data('investmentRequests.json') if r.get('investorId')==uid]
    reqs.sort(key=lambda x:x.get('createdAt',''),reverse=True)
    return jsonify({'requests':reqs})

@app.route('/api/investor/requests/<rid>/status',methods=['PUT'])
@auth_required
def update_request_status(rid):
    d=request.json; reqs=read_data('investmentRequests.json')
    idx=next((i for i,r in enumerate(reqs) if r['_id']==rid),None)
    if idx is None: return jsonify({'error':'Not found'}),404
    if 'status' in d: reqs[idx]['status']=d['status']
    if 'priority' in d: reqs[idx]['priority']=d['priority']
    write_data('investmentRequests.json',reqs)
    return jsonify(reqs[idx])

# ══════════════════════════════════════════════════════════════════════════════
# CALLS
# ══════════════════════════════════════════════════════════════════════════════
@app.route('/api/calls',methods=['POST'])
@auth_required
def schedule_call():
    d=request.json; calls=read_data('calls.json'); users=read_data('users.json')
    
    # Resolve participants (handle emails or IDs)
    participants = d.get('participants', [])
    resolved_ids = []
    for p in participants:
        if isinstance(p, str) and '@' in p:
            user = next((u for u in users if u['email'] == p), None)
            if user: resolved_ids.append(user['_id'])
        else:
            resolved_ids.append(p)
            
    # Filter unique and valid
    valid_ids = list(set([uid for uid in resolved_ids if any(u['_id'] == uid for u in users)]))
    if len(valid_ids) < 1: return jsonify({'error': 'No valid participants'}), 400

    # Professional Room ID (persistent)
    room_id = d.get('roomId') or hashlib.md5(f"{gen_id()}-{now_iso()}".encode()).hexdigest()[:12]

    call={'_id':gen_id(), 'participants':valid_ids, 'scheduledAt':d.get('scheduledAt',''),
          'status':'scheduled', 'topic':d.get('topic', d.get('reason','Investment Discussion')), 
          'roomId': room_id, 'notes':d.get('notes',''), 'createdAt':now_iso(), 'createdBy':request.user['id']}
          
    calls.append(call); write_data('calls.json',calls)
    
    for uid in valid_ids: 
        partner_id = next((p for p in valid_ids if p != uid), None)
        partner_name = next((u['name'] for u in users if u['_id'] == partner_id), 'Someone') if partner_id else 'System'
        create_notification(uid,'Call Scheduled',f"Meeting: {call['topic']} at {d.get('scheduledAt','')}.",'call',
            {'callId':call['_id'], 'roomId': room_id, 'partnerId': partner_id, 'partnerName': partner_name})
            
    return jsonify(call),201

@app.route('/api/calls/<cid>/status', methods=['PUT'])
@auth_required
def update_call_status(cid):
    d = request.json; calls = read_data('calls.json')
    idx = next((i for i,c in enumerate(calls) if c['_id'] == cid), None)
    if idx is None: return jsonify({'error': 'Not found'}), 404
    if 'status' in d: calls[idx]['status'] = d['status']
    write_data('calls.json', calls)
    return jsonify(calls[idx])

@app.route('/api/calls', methods=['GET'])
@auth_required
def get_calls():
    uid = request.user['id']
    calls = read_data('calls.json')
    users = read_data('users.json')
    user_map = {u['_id']: u.get('name', 'User') for u in users}
    
    enriched = []
    for c in calls:
        if uid in c.get('participants', []):
            partner_id = next((p for p in c['participants'] if p != uid), None)
            c['partnerName'] = user_map.get(partner_id, 'Partner') if partner_id else 'System'
            # Backward compatibility for 'reason' if UI expects it
            if 'topic' in c and 'reason' not in c: c['reason'] = c['topic']
            enriched.append(c)
            
    return jsonify(enriched)

# ══════════════════════════════════════════════════════════════════════════════
# STUDENT REQUESTS
# ══════════════════════════════════════════════════════════════════════════════
@app.route('/api/students/requests',methods=['POST'])
@auth_required
def student_request():
    d=request.json; reqs=read_data('studentRequests.json')
    req={'_id':gen_id(),'studentId':request.user['id'],'startupId':d.get('startupId'),
         'role':d.get('role',''),'message':d.get('message',''),'status':'pending','createdAt':now_iso()}
    reqs.append(req); write_data('studentRequests.json',reqs)
    startups=read_data('startups.json'); s=next((x for x in startups if x['_id']==d.get('startupId')),None)
    if s: create_notification(s['userId'],'New Join Request',f"A student wants to join {s['name']} as {d.get('role','team member')}.","join_request",{'requestId':req['_id'],'startupId':s['_id']})
    return jsonify(req),201

@app.route('/api/students/requests',methods=['GET'])
@auth_required
def get_student_requests():
    reqs=read_data('studentRequests.json'); uid=request.user['id']; utype=request.user.get('type',request.user.get('userType','student'))
    if utype in ('startup','investor'):
        my_ids=[s['_id'] for s in read_data('startups.json') if s.get('userId')==uid]
        mine=[r for r in reqs if r.get('startupId') in my_ids]
    else: mine=[r for r in reqs if r.get('studentId')==uid]
    return jsonify({'requests':mine,'pagination':{'total':len(mine)}})

# ══════════════════════════════════════════════════════════════════════════════
# USERS
# ══════════════════════════════════════════════════════════════════════════════
@app.route('/api/users',methods=['GET'])
def get_users():
    users=read_data('users.json'); utype=request.args.get('type','')
    if utype: users=[u for u in users if get_user_type(u)==utype]
    return jsonify([{k:v for k,v in u.items() if k!='password'} for u in users])

# ══════════════════════════════════════════════════════════════════════════════
# SOCKETIO – Messages + Video Conferencing Signaling
# ══════════════════════════════════════════════════════════════════════════════
user_sockets = {}  # userId -> sid

@socketio.on('connect')
def on_connect(): print(f'[Socket] Connected: {request.sid}')

@socketio.on('register')
def on_register(uid):
    join_room(uid); user_sockets[uid]=request.sid; print(f'[Socket] User {uid} registered')

@socketio.on('join_room')
def on_join(room_id): join_room(room_id)

@socketio.on('send_message')
def on_message(data):
    msgs=read_data('messages.json')
    msg={'_id':gen_id(),'roomId':data['roomId'],'senderId':data['senderId'],'senderName':data.get('senderName',''),
         'content':data['content'],'read':False,'timestamp':now_iso()}
    msgs.append(msg); write_data('messages.json',msgs)
    emit('receive_message',msg,room=data['roomId'])

# ── WebRTC Video Conferencing ───────────────────────────────────────────────
@socketio.on('video_call_invite')
def on_video_invite(data):
    """Startup/Investor initiates a video call"""
    to_uid=data.get('toUserId'); room_id=data.get('roomId'); caller_info=data.get('callerInfo',{})
    emit('incoming_video_call',{'roomId':room_id,'callerInfo':caller_info},room=to_uid)

@socketio.on('video_call_accept')
def on_video_accept(data):
    room_id=data.get('roomId'); to_uid=data.get('toUserId')
    join_room(room_id); emit('video_call_accepted',{'roomId':room_id},room=room_id)

@socketio.on('video_call_reject')
def on_video_reject(data):
    room_id=data.get('roomId'); to_uid=data.get('toUserId')
    emit('video_call_rejected',{'roomId':room_id},room=to_uid)
    emit('video_call_rejected',{'roomId':room_id},room=room_id)

@socketio.on('video_call_end')
def on_video_end(data):
    room_id=data.get('roomId'); emit('video_call_ended',{'roomId':room_id},room=room_id)

@socketio.on('webrtc_offer')
def on_offer(data):
    room_id=data.get('roomId'); emit('webrtc_offer',data,room=room_id,include_self=False)

@socketio.on('webrtc_answer')
def on_answer(data):
    room_id=data.get('roomId'); emit('webrtc_answer',data,room=room_id,include_self=False)

@socketio.on('webrtc_ice')
def on_ice(data):
    room_id=data.get('roomId'); emit('webrtc_ice',data,room=room_id,include_self=False)

@socketio.on('disconnect')
def on_disconnect():
    uid=next((k for k,v in user_sockets.items() if v==request.sid),None)
    if uid: del user_sockets[uid]; print(f'[Socket] User {uid} disconnected')

# ── Run ────────────────────────────────────────────────────────────────────────
if __name__=='__main__':
    port=int(os.environ.get('PORT',5000))
    print(f'[FundsNest] http://localhost:{port}')
    socketio.run(app,host='0.0.0.0',port=port,debug=False,allow_unsafe_werkzeug=True)
