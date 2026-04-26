"""
ml_service.py - Advanced Pitch Analysis & Feature Extraction
"""
import re, math
from collections import Counter

# Stemming (Porter Lite)
def stem(word):
    word = word.lower()
    if len(word) < 3: return word
    if word.endswith('ing'): return word[:-3]
    if word.endswith('ed'): return word[:-2]
    if word.endswith('s'): return word[:-1]
    return word

STOP_WORDS = {'the','a','an','and','or','but','in','on','at','to','for','of','with','by','is','it','this','that','are','was','be','as','we','our','has','have','i','you','he','she','they','it','me','him','her','them','my','your','his','her','its','our','their'}

def tokenize(text):
    if not text: return []
    # Clean and split
    words = re.findall(r'\b[a-z]{3,}\b', text.lower())
    # Filter stopwords and stem
    return [stem(w) for w in words if w not in STOP_WORDS]

class PitchAnalyzer:
    def __init__(self):
        self.domain_keywords = {
            'Healthcare':    ['health','medical','doctor','patient','hospital','biotech','pharma','clin','cure'],
            'FinTech':       ['finance','bank','crypto','payment','wallet','loan','fintech','money','invest'],
            'Education':     ['education','school','learn','student','course','training','teach','academic'],
            'Environmental': ['energy','solar','wind','recycle','waste','green','climate','eco','sustain'],
            'Technology':    ['tech','app','software','platform','ai','data','cloud','saas','iot','digital'],
            'ECommerce':     ['shop','retail','commerce','market','delivery','sale','buy','customer'],
        }

    def detect_domain(self, tokens):
        token_set = set(tokens)
        scores = {d: sum(1 for k in kws if stem(k) in token_set) for d, kws in self.domain_keywords.items()}
        return max(scores, key=scores.get, default='Technology')

    def extract_keywords(self, tokens, top=10):
        freq = Counter(tokens)
        total = sum(freq.values())
        if not total: return []
        # Basic TF-IDF style weighting (IDF is mocked here as log(1 + 1/freq))
        scored = [(t, c/total * math.log(1 + 1/c)) for t, c in freq.items()]
        scored.sort(key=lambda x: -x[1])
        return [t for t, _ in scored[:top]]

    def analyze(self, content):
        tokens = tokenize(content)
        domain = self.detect_domain(tokens)
        keywords = self.extract_keywords(tokens)
        
        # Risk Detection
        sentiment_pos = {'good','great','innovative','sustainable','efficient','profit','growth','success','strong','unique'}
        sentiment_neg = {'risk','fail','loss','debt','problem','issue','challenge','difficult','uncertain'}
        
        token_set = set(tokens)
        pos_count = len(token_set & sentiment_pos)
        neg_count = len(token_set & sentiment_neg)
        
        # Risk Hierarchy: Low, Medium, High
        if neg_count > pos_count or len(tokens) < 15:
            risk = 'High'
        elif pos_count > neg_count + 2 and len(set(tokens)) > 25:
            risk = 'Low'
        else:
            risk = 'Medium'
            
        return {
            'domain': domain,
            'keywords': keywords,
            'riskLevel': risk,
            'tokenCount': len(tokens),
            'uniqueTokens': len(set(tokens))
        }

analyzer = PitchAnalyzer()

# Bridge for app.py
def process_pitch(content):
    return analyzer.analyze(content)
