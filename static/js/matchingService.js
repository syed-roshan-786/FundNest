/**
 * FundsNest Matching Service
 * Implements two-stage matching:
 * 1. Hard Filters (Funding & Risk)
 * 2. Semantic Matching (TF-IDF, Porter Stemmer, Cosine Similarity)
 */

const MatchingService = (() => {
    
    // ── Porter Stemmer Algorithm ──────────────────────────────────────────────
    // A standard implementation of the Porter Stemming algorithm for text normalization.
    const stemmer = (function() {
        var step2list = {
                "ational" : "ate", "tional" : "tion", "enci" : "ence", "anci" : "ance",
                "izer" : "ize", "bli" : "ble", "alli" : "al", "entli" : "ent",
                "eli" : "e", "ousli" : "ous", "ization" : "ize", "ation" : "ize",
                "ator" : "ize", "alism" : "al", "iveness" : "ive", "fulness" : "ful",
                "ousness" : "ous", "aliti" : "al", "iviti" : "ive", "biliti" : "ble", "logi" : "log"
            },
            step3list = {
                "icate" : "ic", "ative" : "", "alize" : "al", "iciti" : "ic",
                "ical" : "ic", "ful" : "", "ness" : ""
            },
            c = "[^aeiou]",          // consonant
            v = "[aeiouy]",          // vowel
            C = c + "[^aeiouy]*",    // consonant sequence
            V = v + "[aeiou]*",      // vowel sequence

            mgr0 = "^(" + C + ")?" + V + C,               // [C]VC... is m>0
            meq1 = "^(" + C + ")?" + V + C + "(" + V + ")?$",  // [C]VC[V] is m=1
            mgr1 = "^(" + C + ")?" + V + C + V + C,       // [C]VCVC... is m>1
            s_v  = "^(" + C + ")?" + v;                   // vowel in stem

        return function (w) {
            var stem, suffix, firstch, re, re2, re3, re4, fp;
            if (w.length < 3) return w;
            firstch = w.substr(0,1);
            if (firstch == "y") w = firstch.toUpperCase() + w.substr(1);

            // Step 1a
            re = /^(.+?)(ss|i)es$/; re2 = /^(.+?)([^s])s$/;
            if (re.test(w)) w = w.replace(re,"$1$2");
            else if (re2.test(w)) w = w.replace(re2,"$1$2");

            // Step 1b
            re = /^(.+?)eed$/; re2 = /^(.+?)(ed|ing)$/;
            if (re.test(w)) {
                fp = re.exec(w); re = new RegExp(mgr0);
                if (re.test(fp[1])) { re = /.$/; w = w.replace(re,""); }
            } else if (re2.test(w)) {
                fp = re2.exec(w); stem = fp[1]; re2 = new RegExp(s_v);
                if (re2.test(stem)) {
                    w = stem; re2 = /(at|bl|iz)$/; re3 = new RegExp("([^aeiouylsz])\\1$");
                    re4 = new RegExp("^" + C + v + "[^aeiouwxy]$");
                    if (re2.test(w)) w += "e";
                    else if (re3.test(w)) { re = /.$/; w = w.replace(re,""); }
                    else if (re4.test(w)) w += "e";
                }
            }

            // Step 1c
            re = /^(.+?)y$/;
            if (re.test(w)) {
                fp = re.exec(w); stem = fp[1]; re = new RegExp(s_v);
                if (re.test(stem)) w = stem + "i";
            }

            // Step 2
            re = /^(.+?)(ational|tional|enci|anci|izer|bli|alli|entli|eli|ousli|ization|ation|ator|alism|iveness|fulness|ousness|aliti|iviti|biliti|logi)$/;
            if (re.test(w)) {
                fp = re.exec(w); stem = fp[1]; suffix = fp[2]; re = new RegExp(mgr0);
                if (re.test(stem)) w = stem + step2list[suffix];
            }

            // Step 3
            re = /^(.+?)(icate|ative|alize|iciti|ical|ful|ness)$/;
            if (re.test(w)) {
                fp = re.exec(w); stem = fp[1]; suffix = fp[2]; re = new RegExp(mgr0);
                if (re.test(stem)) w = stem + step3list[suffix];
            }

            // Step 4
            re = /^(.+?)(al|ance|ence|er|ic|able|ible|ant|ement|ment|ent|ou|ism|ate|iti|ous|ive|ize)$/;
            re2 = /^(.+?)(s|t)(ion)$/;
            if (re.test(w)) {
                fp = re.exec(w); stem = fp[1]; re = new RegExp(mgr1);
                if (re.test(stem)) w = stem;
            } else if (re2.test(w)) {
                fp = re2.exec(w); stem = fp[1] + fp[2]; re2 = new RegExp(mgr1);
                if (re2.test(stem)) w = stem;
            }

            // Step 5
            re = /^(.+?)e$/; re2 = /^(.+?)e$/; re3 = new RegExp("^" + C + v + "[^aeiouwxy]$");
            if (re.test(w)) {
                fp = re.exec(w); stem = fp[1]; re = new RegExp(mgr1);
                re2 = new RegExp(meq1);
                if (re.test(stem) || (re2.test(stem) && !(re3.test(stem)))) w = stem;
            }
            re = /ll$/; re2 = new RegExp(mgr1);
            if (re.test(w) && re2.test(w)) { re = /.$/; w = w.replace(re,""); }

            if (firstch == "y") w = firstch.toLowerCase() + w.substr(1);
            return w;
        }
    })();

    // ── Semantic Helpers ──────────────────────────────────────────────────────
    
    const STOP_WORDS = new Set(['the','a','an','and','or','but','in','on','at','to','for','of','with','by','is','it','this','that','are','was','be','as','we','our','has','have','i','you','he','she','they','it','me','him','her','them','my','your','his','her','its','our','their']);

    function tokenize(text) {
        if (!text) return [];
        return text.toLowerCase()
            .replace(/[^a-z0-9 ]/g, ' ')
            .split(/\s+/)
            .filter(w => w.length > 2 && !STOP_WORDS.has(w))
            .map(w => stemmer(w));
    }

    function getVector(tokens) {
        const freq = {};
        tokens.forEach(t => freq[t] = (freq[t] || 0) + 1);
        return freq;
    }

    function cosineSimilarity(v1, v2) {
        const words = new Set([...Object.keys(v1), ...Object.keys(v2)]);
        let dotProduct = 0, mag1 = 0, mag2 = 0;
        
        words.forEach(word => {
            const val1 = v1[word] || 0;
            const val2 = v2[word] || 0;
            dotProduct += val1 * val2;
            mag1 += val1 * val1;
            mag2 += val2 * val2;
        });
        
        const mag = Math.sqrt(mag1) * Math.sqrt(mag2);
        return mag === 0 ? 0 : dotProduct / mag;
    }

    // ── Public API ────────────────────────────────────────────────────────────

    /**
     * Finds the best matching investors for a given startup.
     * @param {Object} startup Startup object with aiAnalysis and metadata
     * @param {Array} investors List of all investor users
     * @returns {Array} Sorted list of matched investors with scores and reasons
     */
    function matchInvestors(startup, investors) {
        const startupFunding = startup.fundingGoal || (startup.aiAnalysis?.fundingRequirement) || 50000;
        const startupRisk = startup.aiAnalysis?.riskLevel || 'Medium';
        const startupText = `${startup.industry} ${startup.aiAnalysis?.domain || ''} ${startup.description} ${startup.tagline} ${(startup.aiAnalysis?.keywords || []).join(' ')}`;
        const startupTokens = tokenize(startupText);
        const startupVector = getVector(startupTokens);

        const results = investors.map(investor => {
            const reasons = [];
            let score = 0;

            // 1. PHASE ONE: HARD FILTERS (Deal Breakers)
            const limits = investor.investmentLimits || { min: 0, max: 10000000 };
            const invRisk = investor.riskTolerance || 'Medium';

            // Funding Range Filter
            if (startupFunding < limits.min || startupFunding > limits.max) {
                return null; // Deal breaker
            }

            // Risk Alignment Filter (Strict Hierarchy)
            const riskMap = { 'Low': 1, 'Medium': 2, 'High': 3 };
            if (riskMap[invRisk] < riskMap[startupRisk]) {
                return null; // Deal breaker
            }

            // 2. PHASE TWO: SEMANTIC MATCHING
            const investorText = `${(investor.preferredIndustries || []).join(' ')} ${investor.bio || ''} ${investor.name}`;
            const investorTokens = tokenize(investorText);
            const investorVector = getVector(investorTokens);

            const similarity = cosineSimilarity(startupVector, investorVector);
            score = similarity;

            // 3. GENERATE DYNAMIC REASONS & BOOSTS
            // Industry Match (Direct or via AI Domain)
            const industries = (investor.preferredIndustries || []).map(i => i.toLowerCase());
            const hasIndustryMatch = industries.includes(startup.industry.toLowerCase()) || 
                                     industries.includes(startup.aiAnalysis?.domain?.toLowerCase());

            if (hasIndustryMatch) {
                reasons.push(`Domain Compatibility: Matches your focus in ${startup.industry}`);
                score += 0.15; // Increased boost
            }

            const sharedKeywords = startupTokens.filter(t => investorTokens.includes(t));
            if (sharedKeywords.length >= 2) {
                const displayKeywords = [...new Set(sharedKeywords)].slice(0, 3);
                reasons.push(`Shared Interests: ${displayKeywords.join(', ')}`);
                score += 0.1; // Increased boost
            }

            if (invRisk === startupRisk) {
                reasons.push(`Perfect Risk Alignment: Both ${invRisk} Risk profile`);
                score += 0.05; // Minor boost for alignment
            }

            return {
                ...investor,
                matchScore: Math.min(1.0, score).toFixed(2),
                matchReasons: reasons
            };
        }).filter(r => r !== null && parseFloat(r.matchScore) >= 0.2); // Lowered threshold to 0.2 for better visibility

        return results.sort((a, b) => b.matchScore - a.matchScore);
    }

    return {
        matchInvestors,
        tokenize
    };
})();

// Export for usage
if (typeof module !== 'undefined') module.exports = MatchingService;
