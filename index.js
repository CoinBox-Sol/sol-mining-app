const express = require('express');
const path = require('path');
const mongoose = require('mongoose');
const cors = require('cors');
const multer = require('multer');
const bs58 = require('bs58');
const { Connection, Keypair, PublicKey, Transaction, SystemProgram, sendAndConfirmTransaction } = require('@solana/web3.js');

const app = express();
app.set('etag', false);

app.get('/', (req, res, next) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.set('Pragma', 'no-cache');
  res.set('Expires', '0');
  next();
});

app.use(express.json());
app.use(cors());

const upload = multer({ storage: multer.memoryStorage() });

console.log('CORS is enabled for all origins');

const PORT = process.env.PORT || 3000;
const MONGO_URI = process.env.MONGO_URI;

const SOLANA_RPC_URL = process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com';
const connection = new Connection(SOLANA_RPC_URL, 'confirmed');
const DEPOSIT_WALLET_ADDRESS = process.env.DEPOSIT_WALLET_ADDRESS || 'BY3Tzt5cA8FwoPRw3B265jwb8NDU5dupf76SXwKqjnRZ';

let adminKeypair;
try {
    const secretKeyString = process.env.WALLET_PRIVATE_KEY;
    if (secretKeyString) {
        let secretKey;
        if (secretKeyString.trim().startsWith('[')) {
            secretKey = Uint8Array.from(JSON.parse(secretKeyString));
        } else {
            secretKey = bs58.decode(secretKeyString.trim());
        }
        adminKeypair = Keypair.fromSecretKey(secretKey);
        console.log('Admin Hot Wallet Loaded Successfully:', adminKeypair.publicKey.toBase58());
    } else {
        console.warn('Warning: WALLET_PRIVATE_KEY is not set in environment variables.');
    }
} catch (err) {
    console.error('Wallet Initialization Error: Check WALLET_PRIVATE_KEY format in Render env variables.', err.message);
}

mongoose.connect(MONGO_URI)
    .then(() => console.log('MongoDB Connected Successfully!'))
    .catch(err => console.error('MongoDB Connection Error:', err));

const userSchema = new mongoose.Schema({
    telegramId: { type: String, required: true, unique: true },
    username: { type: String, default: '' },
    firstName: { type: String, default: '' },
    sponsor: { type: String, default: 'None' },
    sponsorLocked: { type: Boolean, default: false },
    isBlocked: { type: Boolean, default: false },

    minedSolBalance: { type: Number, default: 0.0000 },
    availableSolBalance: { type: Number, default: 0.0000 },
    totalSelfFarmingClaimed: { type: Number, default: 0.0000 },
    activePlanTier: { type: String, default: 'NONE' },
    userDepositAmount: { type: Number, default: 0.00 },
    miningSpeedPerSec: { type: Number, default: 0.0000 },
    activeDirectsCount: { type: Number, default: 0 },

    promoBonusBalance: { type: Number, default: 0.0100 },
    promoTopupCount: { type: Number, default: 0 },
    directReferralBonus: { type: Number, default: 0.0000 },
    teamReferralBonus: { type: Number, default: 0.0000 },
    teamOverrideBonus: { type: Number, default: 0.0000 },
    rankRoyaltyBonus: { type: Number, default: 0.0000 },
    lapsedReferralBonus: { type: Number, default: 0.0000 },
    lapsedOverrideBonus: { type: Number, default: 0.0000 },
    lapsedRoyaltyBonus: { type: Number, default: 0.0000 },
    highestAchievedRank: { type: String, default: 'NO RANK' },

    levelVolumes: { type: [Number], default: Array(26).fill(0.0) },
    levelMembersData: { type: mongoose.Schema.Types.Mixed, default: {} },

    userStrongestDone: { type: Number, default: 0.0 },
    userOtherDone: { type: Number, default: 0.0 },
    adminRankOverride: { type: Boolean, default: false },
    adminOverrideUnlockedLevel: { type: Number, default: 0 },

    profileName: { type: String, default: '' },
    profileMobile: { type: String, default: '' },
    profileEmail: { type: String, default: '' },
    profileSolAddress: { type: String, default: '' },

    usedTxHashes: { type: [String], default: [] },

    totalEarnedAmount: { type: Number, default: 0.0000 },
    totalWithdrawn: { type: Number, default: 0.0000 },
    lastWithdrawalAt: { type: Date, default: null },
    activeWithdrawalLock: { type: Boolean, default: false },
    lastMiningTickAt: { type: Number, default: Date.now },
    lastRoyaltyCreditedAt: { type: Date, default: null },
    lastUpdated: { type: Date, default: Date.now }
});

const User = mongoose.model('User', userSchema);

const withdrawalSchema = new mongoose.Schema({
    telegramId: { type: String, required: true, index: true },
    username: { type: String, default: '' },
    requestedAmount: { type: Number, required: true },
    amount: { type: Number, required: true },
    fee: { type: Number, default: 0 },
    netAmount: { type: Number, required: true },
    address: { type: String, required: true },
    txId: { type: String, default: '' },
    status: { type: String, default: 'Pending Admin Approval' },
    createdAt: { type: Date, default: Date.now }
});

const Withdrawal = mongoose.model('Withdrawal', withdrawalSchema);

const depositSchema = new mongoose.Schema({
    telegramId: { type: String, required: true, index: true },
    txHash: { type: String, default: '' },
    amount: { type: Number, required: true },
    source: { type: String, default: 'Blockchain' },
    status: { type: String, default: 'Verified' },
    createdAt: { type: Date, default: Date.now }
});

const Deposit = mongoose.model('Deposit', depositSchema);

function getDailyRateByPlan(planName) {
    if (planName === 'GALAXY') return 0.02;
    if (planName === 'PREMIUM') return 0.015;
    if (planName === 'ADVANCE') return 0.01;
    if (planName === 'STARTER') return 0.005;
    return 0.005;
}

function getPlanTierByDeposit(depositAmt) {
    if (depositAmt >= 25.10) return 'GALAXY';
    if (depositAmt >= 10.10) return 'PREMIUM';
    if (depositAmt >= 2.10) return 'ADVANCE';
    if (depositAmt >= 0.10) return 'STARTER';
    return 'NONE';
}

function getUserMaxCapAmount(userDoc) {
    const dep = Math.max(0, parseFloat(userDoc?.userDepositAmount) || 0);
    if (dep <= 0) return 0;
    const directs = Math.max(0, parseInt(userDoc?.activeDirectsCount, 10) || 0);
    const multiplier = directs >= 1 ? 5.0 : 2.5;
    return Number((dep * multiplier).toFixed(6));
}

function getSumOfBonuses(userDoc) {
    const selfB = Math.max(0, parseFloat(userDoc?.totalSelfFarmingClaimed) || 0);
    const directB = Math.max(0, parseFloat(userDoc?.directReferralBonus) || 0);
    const teamB = Math.max(0, parseFloat(userDoc?.teamReferralBonus) || 0);
    const overrideB = Math.max(0, parseFloat(userDoc?.teamOverrideBonus) || 0);
    const rankB = Math.max(0, parseFloat(userDoc?.rankRoyaltyBonus) || 0);
    return Number((selfB + directB + teamB + overrideB + rankB).toFixed(6));
}

function getRemainingEarningCap(userDoc) {
    const maxCap = getUserMaxCapAmount(userDoc);
    if (maxCap <= 0) return 0;
    const currentEarned = Math.max(getSumOfBonuses(userDoc), parseFloat(userDoc?.totalEarnedAmount) || 0);
    return Math.max(0, Number((maxCap - currentEarned).toFixed(6)));
}

function enforceUserEarningCap(userDoc, options = {}) {
    const { clampExisting = false } = options;
    const maxCap = getUserMaxCapAmount(userDoc);
    const bonusSum = getSumOfBonuses(userDoc);

    if (maxCap <= 0) {
        if (clampExisting) {
            userDoc.totalEarnedAmount = 0;
            userDoc.minedSolBalance = 0;
        }
        return;
    }

    if (bonusSum > maxCap) {
        const excess = Number((bonusSum - maxCap).toFixed(6));
        let remCut = excess;

        const cutField = (fieldName) => {
            if (remCut <= 0) return;
            const cur = Math.max(0, parseFloat(userDoc[fieldName]) || 0);
            const cut = Math.min(cur, remCut);
            userDoc[fieldName] = Number((cur - cut).toFixed(6));
            remCut = Number((remCut - cut).toFixed(6));
        };

        cutField('rankRoyaltyBonus');
        cutField('teamOverrideBonus');
        cutField('teamReferralBonus');
        cutField('directReferralBonus');
        cutField('totalSelfFarmingClaimed');

        const curAvail = Math.max(0, parseFloat(userDoc.availableSolBalance) || 0);
        userDoc.availableSolBalance = Math.max(0, Number((curAvail - excess).toFixed(6)));
    }

    const finalBonusSum = getSumOfBonuses(userDoc);
    const existingEarned = Math.max(0, parseFloat(userDoc.totalEarnedAmount) || 0);

    if (clampExisting) {
        userDoc.totalEarnedAmount = Number(Math.min(maxCap, Math.max(finalBonusSum, existingEarned)).toFixed(6));
    } else {
        userDoc.totalEarnedAmount = Number(Math.min(maxCap, Math.max(finalBonusSum, existingEarned)).toFixed(6));
    }

    const remaining = Math.max(0, Number((maxCap - userDoc.totalEarnedAmount).toFixed(6)));
    if (remaining <= 0) {
        userDoc.minedSolBalance = 0;
        userDoc.miningSpeedPerSec = 0;
    } else {
        const curMined = Math.max(0, parseFloat(userDoc.minedSolBalance) || 0);
        userDoc.minedSolBalance = Math.min(curMined, remaining);
    }
}
function getSolReceivedForWallet(tx, targetWallet) {
    if (!tx || !tx.meta || tx.meta.err) return 0;

    const keys = tx.transaction.message.accountKeys.map(k =>
        typeof k === 'string' ? k : (k.pubkey ? k.pubkey.toString() : '')
    );
    const idx = keys.indexOf(targetWallet);
    if (idx === -1) return 0;

    const preBal = tx.meta.preBalances?.[idx] ?? 0;
    const postBal = tx.meta.postBalances?.[idx] ?? 0;
    const diffLamports = postBal - preBal;

    return diffLamports > 0 ? diffLamports / 1e9 : 0;
}

function calculateMiningSpeedPerSec(planName, depositAmount) {
    const dep = Math.max(0, parseFloat(depositAmount) || 0);
    if (dep <= 0 || !planName || planName === 'NONE') return 0;
    return (dep * getDailyRateByPlan(planName)) / 86400;
}

function applyPromoAutoTopup(userDoc, nowMs = Date.now(), maxTopupsPerCall = 1) {
    let topupsApplied = 0;
    const prevDeposit = Math.max(0, parseFloat(userDoc.userDepositAmount) || 0);
    const prevTier = getPlanTierByDeposit(prevDeposit);
    const prevSpeed = calculateMiningSpeedPerSec(prevTier, prevDeposit);
    const prevTickMs = Number(userDoc.lastMiningTickAt) || (userDoc.lastUpdated ? new Date(userDoc.lastUpdated).getTime() : nowMs);
    const elapsedSec = Math.max(0, Math.min((nowMs - prevTickMs) / 1000, 86400 * 7));

    if (prevDeposit > 0 && prevSpeed > 0 && elapsedSec > 0) {
        userDoc.minedSolBalance = Math.max(0, parseFloat(userDoc.minedSolBalance) || 0) + (prevSpeed * elapsedSec);
    }
    userDoc.lastMiningTickAt = nowMs;

    const unitThreshold = 0.10;
    let currentPromo = Number((parseFloat(userDoc.promoBonusBalance) || 0).toFixed(4));

    while (topupsApplied < maxTopupsPerCall && currentPromo + 1e-9 >= unitThreshold) {
        currentPromo = Number(Math.max(0, currentPromo - unitThreshold).toFixed(4));
        userDoc.userDepositAmount = Number(((parseFloat(userDoc.userDepositAmount) || 0) + unitThreshold).toFixed(4));
        userDoc.promoTopupCount = (parseInt(userDoc.promoTopupCount, 10) || 0) + 1;
        topupsApplied += 1;
    }

    userDoc.promoBonusBalance = currentPromo;

    if (topupsApplied > 0) {
        const updatedDep = Math.max(0, parseFloat(userDoc.userDepositAmount) || 0);
        userDoc.activePlanTier = getPlanTierByDeposit(updatedDep);
        userDoc.miningSpeedPerSec = calculateMiningSpeedPerSec(userDoc.activePlanTier, updatedDep);
    }

    return topupsApplied;
}

function escapeRegex(str) {
    return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function cleanSponsorRaw(sponsorVal) {
    if (!sponsorVal) return 'None';
    const clean = String(sponsorVal).replace(/^@+/, '').trim();
    if (!clean || clean.toLowerCase() === 'none' || clean.toLowerCase() === 'null') return 'None';
    return clean;
}

function cleanSponsorDisplay(sponsorVal) {
    const clean = cleanSponsorRaw(sponsorVal);
    if (clean === 'None') return 'None';
    return /^\d+$/.test(clean) ? clean : `@${clean}`;
}

function formatSponsorForUser(sponsorDoc) {
    if (!sponsorDoc) return 'None';
    const cleanU = sponsorDoc.username ? String(sponsorDoc.username).replace(/^@+/, '').trim() : '';
    return cleanU ? `@${cleanU}` : String(sponsorDoc.telegramId).trim();
}

async function findUserByIdentifier(identifier) {
    if (!identifier) return null;
    const clean = String(identifier).replace(/^@+/, '').trim();
    if (!clean || clean.toLowerCase() === 'none') return null;

    return await User.findOne({
        $or: [
            { telegramId: clean },
            { username: { $regex: new RegExp('^' + escapeRegex(clean) + '$', 'i') } }
        ]
    });
}

function normalizeHandle(val) {
    return String(val || '').replace(/^@+/, '').trim().toLowerCase();
}

function getUserIdentifiersSet(userDoc) {
    const set = new Set();
    if (!userDoc) return set;
    if (userDoc.telegramId) set.add(normalizeHandle(userDoc.telegramId));
    if (userDoc.username) set.add(normalizeHandle(userDoc.username));
    return set;
}

function getDownlineByLevels(allUsers, rootIdentifiersSet, maxLevel = 25) {
    const levelsMap = {};
    const visitedIds = new Set();

    for (const u of allUsers) {
        const idClean = normalizeHandle(u.telegramId);
        const unClean = normalizeHandle(u.username);
        if ((idClean && rootIdentifiersSet.has(idClean)) || (unClean && rootIdentifiersSet.has(unClean))) {
            if (u.telegramId) visitedIds.add(String(u.telegramId).trim());
        }
    }

    let currentSponsors = Array.from(rootIdentifiersSet).filter(Boolean);

    for (let lvl = 1; lvl <= maxLevel; lvl++) {
        if (currentSponsors.length === 0) {
            levelsMap[lvl] = [];
            continue;
        }

        const sponsorSet = new Set(currentSponsors);
        const levelUsers = [];
        const nextSponsors = [];

        for (const candidate of allUsers) {
            const candidateId = candidate.telegramId ? String(candidate.telegramId).trim() : '';
            if (!candidateId || visitedIds.has(candidateId)) continue;

            const spClean = normalizeHandle(candidate.sponsor);
            if (!spClean || spClean === 'none') continue;

            if (sponsorSet.has(spClean)) {
                visitedIds.add(candidateId);
                levelUsers.push(candidate);
                const cIdNorm = normalizeHandle(candidate.telegramId);
                const cUnNorm = normalizeHandle(candidate.username);
                if (cIdNorm) nextSponsors.push(cIdNorm);
                if (cUnNorm) nextSponsors.push(cUnNorm);
            }
        }

        levelsMap[lvl] = levelUsers.map(d => ({
            telegramId: d.telegramId,
            username: d.username || '',
            name: d.profileName || (d.username ? `@${d.username.replace(/^@+/, '')}` : (d.firstName || `User_${String(d.telegramId).slice(-4)}`)),
            deposit: `${(d.userDepositAmount || 0).toFixed(2)} SOL`,
            depositAmount: d.userDepositAmount || 0,
            date: new Date(d.lastUpdated || Date.now()).toISOString().split('T')[0],
            plan: d.activePlanTier || 'NONE',
            level: lvl
        }));

        currentSponsors = Array.from(new Set(nextSponsors));
    }

    return levelsMap;
}

const RANK_TIERS = [
    { name: "STAR RANK", target: 30, strongestNeed: 12, otherNeed: 18, royalty: 0.03 },
    { name: "ORBIT RANK", target: 100, strongestNeed: 40, otherNeed: 60, royalty: 0.10 },
    { name: "SOLAR RANK", target: 300, strongestNeed: 120, otherNeed: 180, royalty: 0.30 },
    { name: "SUPERNOVA RANK", target: 1000, strongestNeed: 400, otherNeed: 600, royalty: 1.00 },
    { name: "GALAXY RANK", target: 3000, strongestNeed: 1200, otherNeed: 1800, royalty: 3.00 },
    { name: "SUPER GALAXY RANK", target: 10000, strongestNeed: 4000, otherNeed: 6000, royalty: 10.00 },
    { name: "CROWN RANK", target: 30000, strongestNeed: 12000, otherNeed: 18000, royalty: 30.00 },
    { name: "GRAND CROWN RANK", target: 100000, strongestNeed: 40000, otherNeed: 60000, royalty: 100.00 },
    { name: "UNIVERSE RANK", target: 300000, strongestNeed: 120000, otherNeed: 180000, royalty: 300.00 },
    { name: "SUPREME UNIVERSE RANK", target: 1000000, strongestNeed: 400000, otherNeed: 600000, royalty: 1000.00 }
];

function computeLegVolumeForBranch(allUsers, branchRootDoc) {
    const rootSet = getUserIdentifiersSet(branchRootDoc);
    const levelsMap = getDownlineByLevels(allUsers, rootSet, 25);

    let branchVolume = parseFloat(branchRootDoc.userDepositAmount) || 0;
    for (let lvl = 1; lvl <= 25; lvl++) {
        const members = levelsMap[lvl] || [];
        for (const m of members) {
            branchVolume += parseFloat(m.depositAmount) || 0;
        }
    }
    return Number(branchVolume.toFixed(4));
}

function getRankRoyaltyAmount(rankName) {
    const clean = String(rankName || 'NO RANK').trim().toUpperCase();
    const tier = RANK_TIERS.find(r => r.name.toUpperCase() === clean);
    return tier ? (parseFloat(tier.royalty) || 0) : 0;
}

function updateUserRankFromLegs(user) {
    const strongest = parseFloat(user.userStrongestDone) || 0;
    const other = parseFloat(user.userOtherDone) || 0;

    let achievedRank = 'NO RANK';

    for (const r of RANK_TIERS) {
        if (strongest >= r.strongestNeed && other >= r.otherNeed) {
            achievedRank = r.name;
        }
    }

    user.highestAchievedRank = achievedRank;
    if (achievedRank === 'NO RANK') {
        user.lastRoyaltyCreditedAt = null;
    }
}

function applyDailyRoyaltyIfDue(userDoc, nowMs = Date.now()) {
    if (!userDoc || userDoc.isBlocked) return 0;

    const currentMs = Number(nowMs) || Date.now();
    const dailyRoyalty = getRankRoyaltyAmount(userDoc.highestAchievedRank);
    if (dailyRoyalty <= 0) return 0;

    const dep = Math.max(0, parseFloat(userDoc.userDepositAmount) || 0);
    const hasActivePkg = dep > 0 && userDoc.activePlanTier && userDoc.activePlanTier !== 'NONE';
    if (!hasActivePkg) return 0;

    const twentyFourHoursMs = 24 * 60 * 60 * 1000;
    const prevCreditedMs = userDoc.lastRoyaltyCreditedAt
        ? new Date(userDoc.lastRoyaltyCreditedAt).getTime()
        : 0;

    if (prevCreditedMs > 0 && (currentMs - prevCreditedMs) < twentyFourHoursMs) {
        return 0;
    }

    const remainingCap = getRemainingEarningCap(userDoc);
    if (remainingCap <= 0) {
        userDoc.lapsedRoyaltyBonus = Number(((parseFloat(userDoc.lapsedRoyaltyBonus) || 0) + dailyRoyalty).toFixed(6));
        userDoc.lastRoyaltyCreditedAt = new Date(currentMs);
        enforceUserEarningCap(userDoc);
        return 0;
    }

    const allowedRoyalty = Math.max(0, Math.min(dailyRoyalty, remainingCap));
    const lapsedNow = Math.max(0, Number((dailyRoyalty - allowedRoyalty).toFixed(6)));

    if (lapsedNow > 0) {
        userDoc.lapsedRoyaltyBonus = Number(((parseFloat(userDoc.lapsedRoyaltyBonus) || 0) + lapsedNow).toFixed(6));
    }

    if (allowedRoyalty > 0) {
        userDoc.rankRoyaltyBonus = Number(((parseFloat(userDoc.rankRoyaltyBonus) || 0) + allowedRoyalty).toFixed(6));
        userDoc.availableSolBalance = Number(((parseFloat(userDoc.availableSolBalance) || 0) + allowedRoyalty).toFixed(6));
        userDoc.totalEarnedAmount = Number(((parseFloat(userDoc.totalEarnedAmount) || 0) + allowedRoyalty).toFixed(6));
        enforceUserEarningCap(userDoc);
    }

    userDoc.lastRoyaltyCreditedAt = new Date(currentMs);
    return allowedRoyalty;
}

const TEAM_REFERRAL_RATES = {
    2: 0.04,
    3: 0.03,
    4: 0.02,
    5: 0.01
};

async function syncReferralBonusesForUpline(uplineDoc, allUsers) {
    if (!uplineDoc) return;
    const hasSelfTopup = (parseFloat(uplineDoc.userDepositAmount) || 0) > 0;
    if (!hasSelfTopup) {
        uplineDoc.directReferralBonus = 0;
        uplineDoc.teamReferralBonus = 0;
        enforceUserEarningCap(uplineDoc);
        return;
    }
    const rootSet = getUserIdentifiersSet(uplineDoc);
    const levelsMap = getDownlineByLevels(allUsers, rootSet, 5);

    const l1Members = levelsMap[1] || [];
    const l1TotalDeposit = l1Members.reduce((sum, m) => sum + (parseFloat(m.depositAmount) || 0), 0);
    const rawDirectBonus = Number((l1TotalDeposit * 0.05).toFixed(6));

    const activeDirects = l1Members.filter(m => (parseFloat(m.depositAmount) || 0) > 0).length;
    let rawTeamBonus = 0;

    for (let lvl = 2; lvl <= 5; lvl++) {
        const reqDirects = lvl - 1;
        const rate = TEAM_REFERRAL_RATES[lvl] || 0;
        if (activeDirects >= reqDirects && rate > 0) {
            const lvlDeposit = (levelsMap[lvl] || []).reduce((sum, m) => sum + (parseFloat(m.depositAmount) || 0), 0);
            rawTeamBonus += lvlDeposit * rate;
        }
    }
    rawTeamBonus = Number(rawTeamBonus.toFixed(6));

    const alreadyLapsed = Math.max(0, parseFloat(uplineDoc.lapsedReferralBonus) || 0);
    const prevDirect = Math.max(0, parseFloat(uplineDoc.directReferralBonus) || 0);
    const prevTeam = Math.max(0, parseFloat(uplineDoc.teamReferralBonus) || 0);

    const totalAccountedSoFar = Number((prevDirect + prevTeam + alreadyLapsed).toFixed(6));
    const totalRawEligible = Number((rawDirectBonus + rawTeamBonus).toFixed(6));
    const newUnaccountedBonus = Math.max(0, Number((totalRawEligible - totalAccountedSoFar).toFixed(6)));

    if (newUnaccountedBonus <= 0 || uplineDoc.isBlocked) {
        enforceUserEarningCap(uplineDoc);
        return;
    }

    const targetDirectTotal = Number((rawDirectBonus - alreadyLapsed).toFixed(6));
    const directGap = Math.max(0, Number((targetDirectTotal - prevDirect).toFixed(6)));

    const remainingCap = getRemainingEarningCap(uplineDoc);
    if (remainingCap <= 0) {
        uplineDoc.lapsedReferralBonus = Number((alreadyLapsed + newUnaccountedBonus).toFixed(6));
        enforceUserEarningCap(uplineDoc);
        return;
    }

    const allowedCredit = Math.min(newUnaccountedBonus, remainingCap);
    const lapsedNow = Math.max(0, Number((newUnaccountedBonus - allowedCredit).toFixed(6)));
    const ratio = newUnaccountedBonus > 0 ? (allowedCredit / newUnaccountedBonus) : 0;

    const allowedDirectAdd = Number((directGap * ratio).toFixed(6));
    const allowedTeamAdd = Number((allowedCredit - allowedDirectAdd).toFixed(6));

    uplineDoc.directReferralBonus = Number((prevDirect + allowedDirectAdd).toFixed(6));
    uplineDoc.teamReferralBonus = Number((prevTeam + allowedTeamAdd).toFixed(6));
    uplineDoc.lapsedReferralBonus = Number((alreadyLapsed + lapsedNow).toFixed(6));
    uplineDoc.availableSolBalance = Number(((parseFloat(uplineDoc.availableSolBalance) || 0) + allowedCredit).toFixed(6));
    uplineDoc.totalEarnedAmount = Number(((parseFloat(uplineDoc.totalEarnedAmount) || 0) + allowedCredit).toFixed(6));

    enforceUserEarningCap(uplineDoc);
}

async function recalculateUserLegs(user) {
    try {
        const allUsers = await User.find(
            {},
            'telegramId username firstName profileName sponsor userDepositAmount lastUpdated activePlanTier'
        );

        const rootSet = getUserIdentifiersSet(user);
        const levelsMap = getDownlineByLevels(allUsers, rootSet, 25);
        const directs = levelsMap[1] || [];

        if (!directs || directs.length === 0) {
            user.activeDirectsCount = 0;
            user.directReferralBonus = 0.0;
            user.teamReferralBonus = 0.0;
            if (!user.adminRankOverride) {
                user.userStrongestDone = 0.0;
                user.userOtherDone = 0.0;
            }
            updateUserRankFromLegs(user);
            return;
        }

        const activeDirects = directs.filter(d => (parseFloat(d.depositAmount) || 0) > 0);
        user.activeDirectsCount = activeDirects.length;

        await syncReferralBonusesForUpline(user, allUsers);

        if (!user.adminRankOverride) {
            const branchVolumes = directs.map(d => {
                const directDoc = allUsers.find(u => String(u.telegramId).trim() === String(d.telegramId).trim());
                if (!directDoc) return parseFloat(d.depositAmount) || 0;
                return computeLegVolumeForBranch(allUsers, directDoc);
            });

            branchVolumes.sort((a, b) => b - a);
            user.userStrongestDone = branchVolumes[0] || 0.0;
            user.userOtherDone = branchVolumes.slice(1).reduce((acc, val) => acc + val, 0.0);
        }

        updateUserRankFromLegs(user);
    } catch (err) {
        console.error('Error recalculating legs:', err);
    }
}

async function recalculateSponsorByRef(sponsorRef) {
    let currentRef = cleanSponsorRaw(sponsorRef);
    const visited = new Set();

    while (currentRef && currentRef !== 'None') {
        const sponsorDoc = await findUserByIdentifier(currentRef);
        if (!sponsorDoc) break;

        const docKey = String(sponsorDoc.telegramId).trim();
        if (!docKey || visited.has(docKey)) break;
        visited.add(docKey);

        await recalculateUserLegs(sponsorDoc);
        sponsorDoc.lastUpdated = new Date();
        await sponsorDoc.save();

        currentRef = cleanSponsorRaw(sponsorDoc.sponsor);
    }
}

const OVERRIDE_LEVEL_CONFIG = {
    1:  { rate: 0.15, reqDirect: 0 },
    2:  { rate: 0.10, reqDirect: 2 },
    3:  { rate: 0.05, reqDirect: 3 },
    4:  { rate: 0.03, reqDirect: 4 },
    5:  { rate: 0.02, reqDirect: 5 },
    6:  { rate: 0.02, reqDirect: 6 },
    7:  { rate: 0.02, reqDirect: 7 },
    8:  { rate: 0.02, reqDirect: 8 },
    9:  { rate: 0.02, reqDirect: 9 },
    10: { rate: 0.02, reqDirect: 10 },
    11: { rate: 0.02, reqDirect: 11 },
    12: { rate: 0.02, reqDirect: 12 },
    13: { rate: 0.02, reqDirect: 13 },
    14: { rate: 0.02, reqDirect: 14 },
    15: { rate: 0.02, reqDirect: 15 },
    16: { rate: 0.02, reqDirect: 16 },
    17: { rate: 0.02, reqDirect: 17 },
    18: { rate: 0.02, reqDirect: 18 },
    19: { rate: 0.02, reqDirect: 19 },
    20: { rate: 0.02, reqDirect: 20 },
    21: { rate: 0.02, reqDirect: 21 },
    22: { rate: 0.03, reqDirect: 22 },
    23: { rate: 0.05, reqDirect: 23 },
    24: { rate: 0.10, reqDirect: 24 },
    25: { rate: 0.15, reqDirect: 25 }
};

function getUserDirectBusiness(uplineDoc) {
    const strongest = parseFloat(uplineDoc.userStrongestDone) || 0;
    const other = parseFloat(uplineDoc.userOtherDone) || 0;
    return strongest + other;
}

async function distributeTeamOverrideBonus(claimerUser, claimedAmount) {
    const amount = parseFloat(claimedAmount) || 0;
    if (!claimerUser || amount <= 0) return;

    let currentSponsorRef = cleanSponsorRaw(claimerUser.sponsor);
    const visited = new Set([normalizeHandle(claimerUser.telegramId), normalizeHandle(claimerUser.username)].filter(Boolean));

    for (let lvl = 1; lvl <= 25; lvl++) {
        if (!currentSponsorRef || currentSponsorRef === 'None') break;

        const uplineDoc = await findUserByIdentifier(currentSponsorRef);
        if (!uplineDoc) break;

        const uplineKeys = [normalizeHandle(uplineDoc.telegramId), normalizeHandle(uplineDoc.username)].filter(Boolean);
        if (uplineKeys.some(k => visited.has(k))) break;
        uplineKeys.forEach(k => visited.add(k));

        const cfg = OVERRIDE_LEVEL_CONFIG[lvl];
        const directBusiness = getUserDirectBusiness(uplineDoc);
        const unlockedLevel = Math.max(0, parseInt(uplineDoc.adminOverrideUnlockedLevel, 10) || 0);
        const isLevelUnlockedByAdmin = lvl <= unlockedLevel;
        const uplineDeposit = parseFloat(uplineDoc.userDepositAmount) || 0;
        const uplineHasSelfTopup =
            uplineDeposit > 0 ||
            (uplineDoc.activePlanTier && uplineDoc.activePlanTier !== 'NONE');

        if (cfg && !uplineDoc.isBlocked && uplineHasSelfTopup && (directBusiness >= cfg.reqDirect || isLevelUnlockedByAdmin)) {
            const rawOverrideAmt = Number((amount * cfg.rate).toFixed(6));
            const remainingCap = getRemainingEarningCap(uplineDoc);
            const allowedOverrideAmt = Math.max(0, Math.min(rawOverrideAmt, remainingCap));
            const lapsedOverrideAmt = Math.max(0, Number((rawOverrideAmt - allowedOverrideAmt).toFixed(6)));

            if (lapsedOverrideAmt > 0) {
                uplineDoc.lapsedOverrideBonus = Number(((parseFloat(uplineDoc.lapsedOverrideBonus) || 0) + lapsedOverrideAmt).toFixed(6));
            }

            if (allowedOverrideAmt > 0) {
                uplineDoc.teamOverrideBonus = Number(((parseFloat(uplineDoc.teamOverrideBonus) || 0) + allowedOverrideAmt).toFixed(6));
                uplineDoc.availableSolBalance = Number(((parseFloat(uplineDoc.availableSolBalance) || 0) + allowedOverrideAmt).toFixed(6));
                uplineDoc.totalEarnedAmount = Number(((parseFloat(uplineDoc.totalEarnedAmount) || 0) + allowedOverrideAmt).toFixed(6));
                enforceUserEarningCap(uplineDoc);
                uplineDoc.lastUpdated = new Date();
                await uplineDoc.save();
            } else if (lapsedOverrideAmt > 0) {
                enforceUserEarningCap(uplineDoc);
                uplineDoc.lastUpdated = new Date();
                await uplineDoc.save();
            }
        }

        currentSponsorRef = cleanSponsorRaw(uplineDoc.sponsor);
    }
}

function extractReferralCode(req) {
    const body = req.body || {};
    const query = req.query || {};
    const raw =
        body.startParam ||
        body.startapp ||
        body.ref ||
        body.referral ||
        body.sponsor ||
        body.start ||
        query.tgWebAppStartParam ||
        query.startapp ||
        query.start ||
        query.ref ||
        null;
    if (!raw) return null;
    const str = String(raw).trim();
    if (!str || str.toLowerCase() === 'none' || str.toLowerCase() === 'null' || str.toLowerCase() === 'undefined') {
        return null;
    }
    return str.replace(/^(ref_|start_|sponsor_)/i, '').trim() || null;
}

app.post('/api/user/verify-deposit', async (req, res) => {
    try {
        const { telegramId, txHash } = req.body || {};
        const cleanId = String(telegramId || '').trim();
        const cleanTx = String(txHash || '').trim();

        if (!cleanId || !cleanTx) {
            return res.status(400).json({ success: false, error: 'Telegram ID and Tx Hash are required' });
        }

        const user = await User.findOne({ telegramId: cleanId });
        if (!user) {
            return res.status(404).json({ success: false, error: 'User not found' });
        }
        if (user.isBlocked) {
            return res.status(403).json({ success: false, error: 'User is blocked by admin' });
        }

        const alreadyUsed = await User.findOne({ usedTxHashes: cleanTx });
        if (alreadyUsed) {
            return res.status(400).json({ success: false, error: 'This transaction hash has already been used' });
        }

        const parsedTx = await connection.getParsedTransaction(cleanTx, {
            commitment: 'confirmed',
            maxSupportedTransactionVersion: 0
        });

        if (!parsedTx) {
            return res.status(400).json({ success: false, error: 'Transaction not found or not confirmed yet on Solana' });
        }

        const receivedSol = getSolReceivedForWallet(parsedTx, DEPOSIT_WALLET_ADDRESS);
        if (receivedSol < 0.10) {
            return res.status(400).json({
                success: false,
                error: `Minimum deposit is 0.10 SOL. Detected ${receivedSol.toFixed(4)} SOL to deposit wallet.`
            });
        }

        const nowMs = Date.now();
        const prevDeposit = Math.max(0, parseFloat(user.userDepositAmount) || 0);
        const prevSpeed = calculateMiningSpeedPerSec(user.activePlanTier, prevDeposit);
        const prevTickMs = Number(user.lastMiningTickAt) || (user.lastUpdated ? new Date(user.lastUpdated).getTime() : nowMs);
        const elapsedSec = Math.max(0, (nowMs - prevTickMs) / 1000);
        if (prevDeposit > 0 && prevSpeed > 0) {
            user.minedSolBalance = Math.max(0, parseFloat(user.minedSolBalance) || 0) + (prevSpeed * elapsedSec);
        }

        const newDepositAmount = Number((prevDeposit + receivedSol).toFixed(4));
        const newPlanTier = getPlanTierByDeposit(newDepositAmount);

        user.userDepositAmount = newDepositAmount;
        user.activePlanTier = newPlanTier;
        user.miningSpeedPerSec = calculateMiningSpeedPerSec(newPlanTier, newDepositAmount);
        user.lastMiningTickAt = nowMs;
        user.lastUpdated = new Date(nowMs);
        user.usedTxHashes = Array.isArray(user.usedTxHashes) ? [...user.usedTxHashes, cleanTx] : [cleanTx];

        await recalculateUserLegs(user);
        applyPromoAutoTopup(user, nowMs);
        await user.save();

        await Deposit.create({
            telegramId: user.telegramId,
            txHash: cleanTx,
            amount: Number(receivedSol.toFixed(4)),
            source: 'Blockchain',
            status: 'Verified',
            createdAt: new Date(nowMs)
        });

        if (user.sponsor && user.sponsor !== 'None') {
            await recalculateSponsorByRef(user.sponsor);
        }

        return res.json({
            success: true,
            addedSol: receivedSol,
            user: {
                telegramId: user.telegramId,
                userDepositAmount: user.userDepositAmount,
                activePlanTier: user.activePlanTier,
                miningSpeedPerSec: user.miningSpeedPerSec,
                minedSolBalance: user.minedSolBalance,
                directReferralBonus: user.directReferralBonus || 0,
                activeDirectsCount: user.activeDirectsCount || 0,
                promoBonusBalance: user.promoBonusBalance ?? 0.0100,
                promoTopupCount: user.promoTopupCount || 0
            }
        });
    } catch (err) {
        console.error('Verify Deposit Error:', err);
        return res.status(500).json({ success: false, error: err.message || 'Verification failed' });
    }
});

app.post('/api/user/claim', async (req, res) => {
    try {
        const { telegramId, claimedAmount } = req.body;
        if (!telegramId) {
            return res.status(400).json({ success: false, error: 'Telegram ID is required' });
        }

        const tgIdStr = String(telegramId).trim();
        let user = await User.findOne({ telegramId: tgIdStr });
        if (!user) {
            return res.status(404).json({ success: false, error: 'User not found' });
        }

        const nowMs = Date.now();
        const currentDeposit = Math.max(0, parseFloat(user.userDepositAmount) || 0);
        const speedPerSec = calculateMiningSpeedPerSec(user.activePlanTier, currentDeposit);
        const prevTickMs = Number(user.lastMiningTickAt) || (user.lastUpdated ? new Date(user.lastUpdated).getTime() : nowMs);
        const elapsedSec = Math.max(0, (nowMs - prevTickMs) / 1000);
        const accruedSinceLastTick = currentDeposit > 0 ? (speedPerSec * elapsedSec) : 0;

        const totalServerMined = Math.max(0, (parseFloat(user.minedSolBalance) || 0) + accruedSinceLastTick);
        const reqAmt = Math.max(0, parseFloat(claimedAmount) || 0);
        const remainingCap = getRemainingEarningCap(user);
        const rawClaim = totalServerMined > 0 ? totalServerMined : reqAmt;
        const finalClaim = Math.max(0, Math.min(rawClaim, remainingCap));

        if (finalClaim > 0) {
            user.availableSolBalance = Number(((parseFloat(user.availableSolBalance) || 0) + finalClaim).toFixed(6));
            user.totalSelfFarmingClaimed = Number(((parseFloat(user.totalSelfFarmingClaimed) || 0) + finalClaim).toFixed(6));
            user.totalEarnedAmount = Number(((parseFloat(user.totalEarnedAmount) || 0) + finalClaim).toFixed(6));
            enforceUserEarningCap(user);
            await distributeTeamOverrideBonus(user, finalClaim);
        } else {
            enforceUserEarningCap(user);
        }
        user.minedSolBalance = 0;
        user.miningSpeedPerSec = getRemainingEarningCap(user) > 0 ? speedPerSec : 0;
        user.lastMiningTickAt = nowMs;
        user.lastUpdated = new Date(nowMs);
        await user.save();

        return res.json({
            success: true,
            user: {
                telegramId: user.telegramId,
                minedSolBalance: 0,
                availableSolBalance: user.availableSolBalance || 0,
                totalSelfFarmingClaimed: user.totalSelfFarmingClaimed || 0,
                selfFarmingBonus: user.totalSelfFarmingClaimed || 0,
                self_farming_bonus: user.totalSelfFarmingClaimed || 0,
                directReferralBonus: user.directReferralBonus || 0,
                direct_referral_bonus: user.directReferralBonus || 0,
                promoBonusBalance: user.promoBonusBalance ?? 0.0100,
                promoTopupCount: user.promoTopupCount || 0
            }
        });
    } catch (err) {
        console.error('Claim Route Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/user/sync', async (req, res) => {
    try {
        const {
            telegramId,
            username,
            firstName,
            availableSolBalance,
            totalSelfFarmingClaimed,
            activePlanTier,
            userDepositAmount,
            promoBonusBalance,
            profileName,
            profileMobile,
            profileEmail,
            profileSolAddress
        } = req.body;

        if (!telegramId) {
            return res.status(400).json({ error: 'Telegram ID is required' });
        }

        const tgIdStr = String(telegramId).trim();
        const refCode = extractReferralCode(req);

        let user = await User.findOne({ telegramId: tgIdStr });
        let isNewUser = false;
        let sponsorAssignedNow = false;

        if (!user) {
            isNewUser = true;
            const cleanU = username ? String(username).replace(/^@+/, '').trim() : '';
            const defaultProfileName = profileName || (cleanU ? `@${cleanU}` : (firstName || `User_${tgIdStr.slice(-4)}`));
            let initialSponsor = 'None';
            let initialLock = false;

            if (refCode && refCode !== tgIdStr) {
                const sponsorUser = await findUserByIdentifier(refCode);
                if (sponsorUser && String(sponsorUser.telegramId).trim() !== tgIdStr) {
                    initialSponsor = formatSponsorForUser(sponsorUser);
                    initialLock = true;
                    sponsorAssignedNow = true;
                }
            }

            user = new User({
                telegramId: tgIdStr,
                username: cleanU,
                firstName: firstName || '',
                profileName: defaultProfileName,
                sponsor: initialSponsor,
                sponsorLocked: initialLock,
                activePlanTier: 'NONE',
                userDepositAmount: 0.00,
                miningSpeedPerSec: 0.0000,
                promoBonusBalance: 0.0100,
                promoTopupCount: 0,
                lastMiningTickAt: Date.now()
            });
        } else {
            if (user.isBlocked) {
                return res.status(403).json({ success: false, error: 'User is blocked by admin' });
            }

            const currentSpClean = cleanSponsorRaw(user.sponsor);
            if (currentSpClean !== 'None') {
                user.sponsor = cleanSponsorDisplay(currentSpClean);
                if (!user.sponsorLocked) user.sponsorLocked = true;
            } else if (!user.sponsorLocked && refCode && refCode !== tgIdStr) {
                const sponsorUser = await findUserByIdentifier(refCode);
                if (sponsorUser && String(sponsorUser.telegramId).trim() !== tgIdStr) {
                    user.sponsor = formatSponsorForUser(sponsorUser);
                    user.sponsorLocked = true;
                    sponsorAssignedNow = true;
                }
            }
        }

        if (username && typeof username === 'string' && username.trim() !== '' && username !== 'undefined') {
            user.username = username.replace(/^@+/, '').trim();
        }

        if (firstName && typeof firstName === 'string' && firstName.trim() !== '' && firstName !== 'undefined') {
            user.firstName = firstName;
        }

        if (profileName && typeof profileName === 'string' && profileName.trim() !== '') {
            user.profileName = profileName;
        } else if (!user.profileName) {
            user.profileName = user.username ? `@${user.username.replace(/^@+/, '')}` : (user.firstName || `User_${user.telegramId.slice(-4)}`);
        }

        if (profileMobile !== undefined) user.profileMobile = profileMobile;
        if (profileEmail !== undefined) user.profileEmail = profileEmail;
        if (profileSolAddress !== undefined) user.profileSolAddress = profileSolAddress;

        const isExplicitClaim = req.body.isClaim === true;

        await recalculateUserLegs(user);
        user.activeDirectsCount = Math.max(0, parseInt(user.activeDirectsCount, 10) || 0);

        const nowMs = Date.now();
        applyPromoAutoTopup(user, nowMs);
        applyDailyRoyaltyIfDue(user, nowMs);

        const currentDeposit = Math.max(0, parseFloat(user.userDepositAmount) || 0);
        const planTier = getPlanTierByDeposit(currentDeposit);
        const speedPerSec = calculateMiningSpeedPerSec(planTier, currentDeposit);

        user.activePlanTier = planTier;
        user.miningSpeedPerSec = speedPerSec;

        const prevTickMs = Number(user.lastMiningTickAt) || (user.lastUpdated ? new Date(user.lastUpdated).getTime() : nowMs);
        const elapsedSec = Math.max(0, Math.min((nowMs - prevTickMs) / 1000, 86400 * 7));
        const accruedSinceLastTick = (currentDeposit > 0 && speedPerSec > 0) ? (speedPerSec * elapsedSec) : 0;

        if (isExplicitClaim) {
            const rawToClaim = Math.max(0, (parseFloat(user.minedSolBalance) || 0) + accruedSinceLastTick);
            const remainingCap = getRemainingEarningCap(user);
            const totalToClaim = Math.max(0, Math.min(rawToClaim, remainingCap));

            if (totalToClaim > 0) {
                user.totalSelfFarmingClaimed = Number(((parseFloat(user.totalSelfFarmingClaimed) || 0) + totalToClaim).toFixed(6));
                user.availableSolBalance = Number(((parseFloat(user.availableSolBalance) || 0) + totalToClaim).toFixed(6));
                user.totalEarnedAmount = Number(((parseFloat(user.totalEarnedAmount) || 0) + totalToClaim).toFixed(6));
                enforceUserEarningCap(user);
                await distributeTeamOverrideBonus(user, totalToClaim);
            } else {
                enforceUserEarningCap(user);
            }
            user.minedSolBalance = 0;
            user.lastMiningTickAt = nowMs;
        } else {
            const baseMined = Math.max(0, parseFloat(user.minedSolBalance) || 0);
            const remainingCap = getRemainingEarningCap(user);
            const nextMined = currentDeposit > 0 ? Math.min(remainingCap, baseMined + accruedSinceLastTick) : 0;
            user.minedSolBalance = Number(Math.max(0, nextMined).toFixed(8));
            enforceUserEarningCap(user);
            user.lastMiningTickAt = nowMs;
        }

        user.lastUpdated = new Date(nowMs);
        enforceUserEarningCap(user, { clampExisting: true });
        const sumBonuses = getSumOfBonuses(user);
        const maxCap = getUserMaxCapAmount(user);
        user.totalEarnedAmount = maxCap > 0
            ? Number(Math.min(maxCap, sumBonuses).toFixed(6))
            : Number(sumBonuses.toFixed(6));
        await user.save();

        if (sponsorAssignedNow && user.sponsor && user.sponsor !== 'None') {
            const sponsorDoc = await findUserByIdentifier(user.sponsor);
            if (sponsorDoc) {
                sponsorDoc.promoBonusBalance = Number(((parseFloat(sponsorDoc.promoBonusBalance) || 0) + 0.01).toFixed(4));
                await recalculateUserLegs(sponsorDoc);
                applyPromoAutoTopup(sponsorDoc, Date.now());
                sponsorDoc.lastUpdated = new Date();
                await sponsorDoc.save();
            }
        } else if (user.sponsor && user.sponsor !== 'None') {
            await recalculateSponsorByRef(user.sponsor);
        }

        const finalUsername = user.username || username || '';
        const formattedSponsor = cleanSponsorDisplay(user.sponsor);

        return res.json({
            success: true,
            isNewUser,
            user: {
                telegramId: user.telegramId,
                username: finalUsername,
                firstName: user.firstName || firstName || '',
                profileName: user.profileName || finalUsername || user.firstName || `User_${user.telegramId.slice(-4)}`,
                profileMobile: user.profileMobile || '',
                profileEmail: user.profileEmail || '',
                profileSolAddress: user.profileSolAddress || '',
                sponsor: formattedSponsor,
                minedSolBalance: user.minedSolBalance || 0,
                availableSolBalance: user.availableSolBalance || 0,
                totalSelfFarmingClaimed: user.totalSelfFarmingClaimed || 0,
                selfFarmingBonus: user.totalSelfFarmingClaimed || 0,
                self_farming_bonus: user.totalSelfFarmingClaimed || 0,
                activePlanTier: user.activePlanTier || 'NONE',
                userDepositAmount: user.userDepositAmount || 0,
                miningSpeedPerSec: user.miningSpeedPerSec || 0,
                activeDirectsCount: user.activeDirectsCount || 0,
                promoBonusBalance: user.promoBonusBalance ?? 0.0100,
                promoTopupCount: user.promoTopupCount || 0,
                directReferralBonus: user.directReferralBonus || 0,
                direct_referral_bonus: user.directReferralBonus || 0,
                teamReferralBonus: user.teamReferralBonus || 0,
                team_referral_bonus: user.teamReferralBonus || 0,
                teamOverrideBonus: user.teamOverrideBonus || 0,
                team_override_bonus: user.teamOverrideBonus || 0,
                rankRoyaltyBonus: user.rankRoyaltyBonus || 0,
                rank_royalty_bonus: user.rankRoyaltyBonus || 0,
                highestAchievedRank: user.highestAchievedRank || 'NO RANK',
                adminOverrideUnlockedLevel: Math.max(0, Math.min(25, parseInt(user.adminOverrideUnlockedLevel, 10) || 0)),
                totalEarnedAmount: user.totalEarnedAmount || 0,
                totalWithdrawn: user.totalWithdrawn || 0,
                lastWithdrawalAt: user.lastWithdrawalAt || null,
                strongestDone: user.userStrongestDone || 0,
                otherDone: user.userOtherDone || 0,
                userStrongestDone: user.userStrongestDone || 0,
                userOtherDone: user.userOtherDone || 0
            }
        });

    } catch (error) {
        console.error('Sync Error:', error);
        res.status(500).json({ error: 'Internal Server Error' });
    }
});

app.post('/api/user/team', async (req, res) => {
    try {
        const { telegramId, username, level } = req.body;
        if (!telegramId && !username) {
            return res.status(400).json({ success: false, error: 'Identifier required' });
        }

        const allUsers = await User.find(
            {},
            'telegramId username firstName profileName sponsor userDepositAmount lastUpdated activePlanTier'
        );

        const rootDoc = await findUserByIdentifier(telegramId || username);
        const rootIdentifiersSet = getUserIdentifiersSet(rootDoc);
        if (telegramId) rootIdentifiersSet.add(normalizeHandle(telegramId));
        if (username) rootIdentifiersSet.add(normalizeHandle(username));

        const levelsMap = getDownlineByLevels(allUsers, rootIdentifiersSet, 25);

        let totalTeamCount = 0;
        let totalTeamVolume = 0;
        const levelCounts = {};
        const levelVolumes = {};

        for (let lvl = 1; lvl <= 25; lvl++) {
            const arr = (levelsMap[lvl] || []).map(m => ({
                name: m.name,
                date: m.date,
                deposit: m.deposit,
                depositAmount: m.depositAmount,
                telegramId: m.telegramId,
                username: m.username,
                plan: m.plan,
                level: m.level
            }));
            levelsMap[lvl] = arr;
            levelCounts[lvl] = arr.length;
            const vol = arr.reduce((acc, m) => acc + (m.depositAmount || 0), 0);
            levelVolumes[lvl] = Number(vol.toFixed(2));
            totalTeamCount += arr.length;
            totalTeamVolume += vol;
        }

        const requestedLevel = parseInt(level, 10);
        const levelMembers = requestedLevel ? (levelsMap[requestedLevel] || []) : undefined;

        res.json({
            success: true,
            directs: levelsMap[1] || [],
            levels: levelsMap,
            levelCounts,
            levelVolumes,
            totalTeamCount,
            totalTeamVolume: Number(totalTeamVolume.toFixed(2)),
            ...(requestedLevel ? { level: requestedLevel, members: levelMembers } : {})
        });
    } catch (err) {
        console.error('Team Fetch Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/user/history', async (req, res) => {
    try {
        const { telegramId, username } = req.body || {};
        const user = await findUserByIdentifier(telegramId || username);
        if (!user) {
            return res.status(404).json({ success: false, error: 'User not found' });
        }

        const tgIdStr = String(user.telegramId).trim();

        const withdrawals = await Withdrawal.find({ telegramId: tgIdStr })
            .sort({ createdAt: -1 })
            .limit(30)
            .lean();

        const depositDocs = await Deposit.find({ telegramId: tgIdStr })
            .sort({ createdAt: -1 })
            .limit(30)
            .lean();

        const existingTxSet = new Set(
            depositDocs.map(d => String(d.txHash || '').trim()).filter(Boolean)
        );

        const deposits = depositDocs.map(d => {
            const dt = d.createdAt ? new Date(d.createdAt) : null;
            const dateStr = dt ? dt.toLocaleDateString() : '-';
            const timeStr = dt ? dt.toLocaleTimeString() : '';
            return {
                id: String(d._id),
                txHash: d.txHash || '',
                amount: `${Number(d.amount || 0).toFixed(4)} SOL`,
                amountValue: Number(d.amount || 0),
                source: d.source || 'Blockchain',
                date: dateStr,
                time: timeStr,
                dateTime: dt ? `${dateStr} ${timeStr}` : '-',
                status: d.status || 'Verified'
            };
        });

        const usedHashes = Array.isArray(user.usedTxHashes) ? [...user.usedTxHashes].reverse() : [];
        let legacyIdx = 0;
        for (const hash of usedHashes) {
            const cleanHash = String(hash || '').trim();
            if (!cleanHash || existingTxSet.has(cleanHash)) continue;
            deposits.push({
                id: `legacy_${cleanHash.slice(0, 8)}_${legacyIdx}`,
                txHash: cleanHash,
                amount: legacyIdx === 0 && deposits.length === 0 && (parseFloat(user.userDepositAmount) || 0) > 0
                    ? `${parseFloat(user.userDepositAmount).toFixed(2)} SOL (Total)`
                    : 'Verified Deposit',
                source: 'Legacy',
                date: '-',
                time: '-',
                dateTime: 'Old Record',
                status: 'Verified'
            });
            legacyIdx += 1;
        }

        return res.json({
            success: true,
            deposits,
            withdrawals: withdrawals.map(w => {
                const dt = w.createdAt ? new Date(w.createdAt) : null;
                const dateStr = dt ? dt.toLocaleDateString() : '-';
                const timeStr = dt ? dt.toLocaleTimeString() : '';
                return {
                    id: String(w._id),
                    amount: Number((parseFloat(w.requestedAmount ?? w.amount) || 0).toFixed(4)),
                    netAmount: Number((parseFloat(w.netAmount) || 0).toFixed(4)),
                    fee: Number((parseFloat(w.fee) || 0).toFixed(4)),
                    address: w.address || '',
                    txId: w.txId || '',
                    status: w.status || 'Pending',
                    date: dateStr,
                    time: timeStr,
                    dateTime: dt ? `${dateStr} ${timeStr}` : '-'
                };
            })
        });
    } catch (err) {
        console.error('User History Fetch Error:', err);
        return res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/admin/search', async (req, res) => {
    try {
        const { query } = req.body;
        if (!query) return res.status(400).json({ success: false, error: 'Query is required' });

        let cleanQuery = String(query).replace(/^@+/, '').trim();
        let user = await User.findOne({
            $or: [
                { username: { $regex: new RegExp('^' + escapeRegex(cleanQuery) + '$', 'i') } },
                { telegramId: cleanQuery }
            ]
        });

        if (!user) {
            return res.status(404).json({ success: false, error: 'User not found' });
        }

        let userRank = user.highestAchievedRank || 'NO RANK';

        const cleanUsername = String(user.username || '').replace(/^@+/, '').trim();

        res.json({
            success: true,
            user: {
                telegramId: user.telegramId,
                username: cleanUsername || user.telegramId,
                deposit: user.userDepositAmount || 0,
                userDepositAmount: user.userDepositAmount || 0,
                activePlanTier: user.activePlanTier || 'NONE',
                sponsor: cleanSponsorRaw(user.sponsor),
                rank: userRank,
                highestAchievedRank: userRank,
                status: user.isBlocked ? 'Blocked' : 'Active',
                availableSolBalance: user.availableSolBalance || 0,
                minedSolBalance: user.minedSolBalance || 0,
                totalSelfFarmingClaimed: user.totalSelfFarmingClaimed || 0,
                selfFarmingBonus: user.totalSelfFarmingClaimed || 0,
                directReferralBonus: user.directReferralBonus || 0,
                teamReferralBonus: user.teamReferralBonus || 0,
                teamOverrideBonus: user.teamOverrideBonus || 0,
                rankRoyaltyBonus: user.rankRoyaltyBonus || 0,
                totalEarnedAmount: user.totalEarnedAmount || 0,
                activeDirectsCount: user.activeDirectsCount || 0,
                strongestDone: user.userStrongestDone || 0,
                otherDone: user.userOtherDone || 0,
                userStrongestDone: user.userStrongestDone || 0,
                userOtherDone: user.userOtherDone || 0,
                promoBonusBalance: user.promoBonusBalance ?? 0.0100,
                promoTopupCount: user.promoTopupCount || 0,
                adminOverrideUnlockedLevel: user.adminOverrideUnlockedLevel || 0,
            }
        });
    } catch (err) {
        console.error('Admin Search Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/admin/balance', async (req, res) => {
    try {
        const { telegramId, username, amount, type } = req.body;
        let query = telegramId ? { telegramId: String(telegramId).trim() } : { username: (username || '').replace(/^@+/, '').trim() };

        let user = await User.findOne(query);
        if (!user) return res.status(404).json({ success: false, error: 'User not found' });

        let val = parseFloat(amount) || 0;
        if (type === 'sub') {
            user.availableSolBalance = Math.max(0, (user.availableSolBalance || 0) - val);
        } else if (type === 'set') {
            user.availableSolBalance = val;
        } else {
            user.availableSolBalance = (user.availableSolBalance || 0) + val;
        }

        await user.save();
        res.json({ success: true, newBalance: user.availableSolBalance, message: 'Balance updated successfully' });
    } catch (err) {
        console.error('Admin Balance Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/admin/topup', async (req, res) => {
    try {
        const { telegramId, username, amount } = req.body;
        let query = telegramId
            ? { telegramId: String(telegramId).trim() }
            : { username: String(username || '').replace(/^@+/, '').trim() };

        let user = await User.findOne(query);
        if (!user) return res.status(404).json({ success: false, error: 'User not found in database' });

        const topupAmount = Number(amount);
        if (!Number.isFinite(topupAmount) || topupAmount <= 0) {
            return res.status(400).json({ success: false, error: 'Invalid top-up amount' });
        }

        const nowMs = Date.now();
        const prevDeposit = Math.max(0, parseFloat(user.userDepositAmount) || 0);
        const prevSpeed = calculateMiningSpeedPerSec(user.activePlanTier, prevDeposit);
        const prevTickMs = Number(user.lastMiningTickAt) || (user.lastUpdated ? new Date(user.lastUpdated).getTime() : nowMs);
        const elapsedSec = Math.max(0, (nowMs - prevTickMs) / 1000);
        if (prevDeposit > 0 && prevSpeed > 0 && elapsedSec > 0) {
            user.minedSolBalance = Math.max(0, parseFloat(user.minedSolBalance) || 0) + (prevSpeed * elapsedSec);
        }

        user.userDepositAmount = Number((prevDeposit + topupAmount).toFixed(4));

        let calculatedTier = 'STARTER';
        if (user.userDepositAmount >= 25.10) {
            calculatedTier = 'GALAXY';
        } else if (user.userDepositAmount >= 10.10) {
            calculatedTier = 'PREMIUM';
        } else if (user.userDepositAmount >= 2.10) {
            calculatedTier = 'ADVANCE';
        } else {
            calculatedTier = 'STARTER';
        }

        user.activePlanTier = calculatedTier;
        user.miningSpeedPerSec = calculateMiningSpeedPerSec(calculatedTier, user.userDepositAmount);
        user.lastMiningTickAt = nowMs;

        await recalculateUserLegs(user);
        user.lastUpdated = new Date(nowMs);
        await user.save();

        await Deposit.create({
            telegramId: user.telegramId,
            txHash: `ADMIN_${nowMs}`,
            amount: Number(topupAmount.toFixed(4)),
            source: 'Admin Top-Up',
            status: 'Verified',
            createdAt: new Date(nowMs)
        });

        if (user.sponsor && user.sponsor !== 'None') {
            await recalculateSponsorByRef(user.sponsor);
        }

        console.log(`Admin Top-Up Successful for User: ${user.telegramId || user.username}, Added: ${topupAmount} SOL, Total Deposit: ${user.userDepositAmount} SOL, Plan: ${calculatedTier}`);

        res.json({
            success: true,
            message: `Successfully processed top-up of ${topupAmount.toFixed(2)} SOL! Total Deposit: ${user.userDepositAmount.toFixed(2)} SOL, Plan: ${calculatedTier}`,
            user: {
                telegramId: user.telegramId,
                username: user.username,
                deposit: user.userDepositAmount,
                plan: user.activePlanTier,
                promoBonusBalance: user.promoBonusBalance,
                promoTopupCount: user.promoTopupCount || 0
            }
        });
    } catch (err) {
        console.error('Admin Top-Up Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/admin/sponsor', async (req, res) => {
    try {
        const body = req.body || {};
        const candidateStr = [
            body.query,
            body.telegramId,
            body.userId,
            body.targetTelegramId,
            body.username,
            body.targetUsername,
            body.search,
            body.user
        ]
            .map(v => (v === undefined || v === null ? '' : String(v).replace(/^@+/, '').trim()))
            .find(Boolean);

        const user = await findUserByIdentifier(candidateStr);
        if (!user) {
            return res.status(404).json({ success: false, error: 'User not found' });
        }

        const rawSponsor = body.sponsor ?? body.newSponsor ?? body.sponsorId ?? body.sponsorUsername ?? body.ref ?? '';
        const cleanSponsor = String(rawSponsor).replace(/^@+/, '').trim();

        const oldSponsor = user.sponsor;
        let nextSponsor = 'None';

        if (cleanSponsor && cleanSponsor.toLowerCase() !== 'none' && cleanSponsor.toLowerCase() !== 'null') {
            const sponsorDoc = await findUserByIdentifier(cleanSponsor);
            if (sponsorDoc) {
                nextSponsor = formatSponsorForUser(sponsorDoc);
            } else {
                nextSponsor = cleanSponsorDisplay(cleanSponsor);
            }
        }

        const wasLocked = Boolean(user.sponsorLocked);
        user.sponsor = nextSponsor;
        user.sponsorLocked = true;
        user.lastUpdated = new Date();
        await user.save();

        if (oldSponsor && oldSponsor !== 'None' && oldSponsor !== nextSponsor) {
            await recalculateSponsorByRef(oldSponsor);
        }
        if (nextSponsor && nextSponsor !== 'None') {
            await recalculateSponsorByRef(nextSponsor);
        }

        res.json({
            success: true,
            message: 'Sponsor updated and locked successfully',
            sponsor: cleanSponsorRaw(user.sponsor),
            sponsorLocked: user.sponsorLocked,
            wasLocked
        });
    } catch (err) {
        console.error('Admin Sponsor Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/admin/block', async (req, res) => {
    try {
        const { telegramId, username } = req.body;
        let query = telegramId ? { telegramId: String(telegramId).trim() } : { username: (username || '').replace(/^@+/, '').trim() };

        let user = await User.findOne(query);
        if (!user) return res.status(404).json({ success: false, error: 'User not found' });

        user.isBlocked = !user.isBlocked;
        await user.save();
        res.json({ success: true, status: user.isBlocked ? 'Blocked' : 'Active', message: 'User status updated' });
    } catch (err) {
        console.error('Admin Block Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/admin/rank', async (req, res) => {
    try {
        const { telegramId, username, rank, strongest, other } = req.body || {};
        const query = telegramId
            ? { telegramId: String(telegramId).trim() }
            : { username: String(username || '').replace(/^@+/, '').trim() };

        const user = await User.findOne(query);
        if (!user) return res.status(404).json({ success: false, error: 'User not found' });

        const cleanRank = String(rank || 'NO RANK').trim().toUpperCase();
        if (cleanRank === 'NO RANK' || cleanRank === 'NONE' || cleanRank === 'RESET') {
            user.adminRankOverride = false;
            user.userStrongestDone = 0;
            user.userOtherDone = 0;
            await recalculateUserLegs(user);
        } else {
            const tier = RANK_TIERS.find(r => r.name.toUpperCase() === cleanRank);
            user.adminRankOverride = true;
            user.highestAchievedRank = tier ? tier.name : cleanRank;
            if (strongest !== undefined && strongest !== null && strongest !== '') {
                user.userStrongestDone = parseFloat(strongest) || 0;
            } else if (tier) {
                user.userStrongestDone = tier.strongestNeed;
            }
            if (other !== undefined && other !== null && other !== '') {
                user.userOtherDone = parseFloat(other) || 0;
            } else if (tier) {
                user.userOtherDone = tier.otherNeed;
            }
            if (tier) {
                applyDailyRoyaltyIfDue(user, Date.now());
            }
        }

        user.lastUpdated = new Date();
        await user.save();
        res.json({
            success: true,
            message: `Rank set to ${user.highestAchievedRank} (Strongest: ${user.userStrongestDone} SOL, Other: ${user.userOtherDone} SOL)`
        });
    } catch (err) {
        console.error('Admin Rank Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/admin/fix-legs', async (req, res) => {
    try {
        const { telegramId, username, strongest, other } = req.body;
        let query = telegramId ? { telegramId: String(telegramId).trim() } : { username: (username || '').replace(/^@+/, '').trim() };

        let user = await User.findOne(query);
        if (!user) return res.status(404).json({ success: false, error: 'User not found' });

        if (strongest !== undefined) user.userStrongestDone = parseFloat(strongest);
        if (other !== undefined) user.userOtherDone = parseFloat(other);

        await user.save();
        res.json({
            success: true,
            message: 'Leg volumes updated successfully!',
            strongest: user.userStrongestDone,
            other: user.userOtherDone
        });
    } catch (err) {
        console.error('Fix Legs Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/admin/override-level', async (req, res) => {
    try {
        const { telegramId, username, unlockedLevel } = req.body || {};
        const user = await findUserByIdentifier(telegramId || username);
        if (!user) {
            return res.status(404).json({ success: false, error: 'User not found' });
        }

        const parsedLevel = Math.max(0, Math.min(25, parseInt(unlockedLevel, 10) || 0));
        user.adminOverrideUnlockedLevel = parsedLevel;
        user.lastUpdated = new Date();
        await user.save();

        return res.json({
            success: true,
            message: `Team override unlocked up to level ${parsedLevel} for ${user.telegramId}`,
            adminOverrideUnlockedLevel: user.adminOverrideUnlockedLevel
        });
    } catch (err) {
        console.error('Admin Override Level Error:', err);
        return res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/admin/set-fields', async (req, res) => {
    try {
        const { telegramId, username, fields } = req.body || {};
        if (!fields || typeof fields !== 'object') {
            return res.status(400).json({ success: false, error: 'fields object is required' });
        }

        const query = telegramId
            ? { telegramId: String(telegramId).trim() }
            : { username: String(username || '').replace(/^@+/, '').trim() };

        const user = await User.findOne(query);
        if (!user) return res.status(404).json({ success: false, error: 'User not found' });

        const allowedKeys = [
            'userDepositAmount',
            'activePlanTier',
            'miningSpeedPerSec',
            'minedSolBalance',
            'availableSolBalance',
            'promoBonusBalance',
            'promoTopupCount',
            'activeDirectsCount',
            'userStrongestDone',
            'userOtherDone',
            'highestAchievedRank',
            'adminRankOverride'
        ];

        const nowMs = Date.now();
        for (const key of allowedKeys) {
            if (fields[key] !== undefined) {
                user[key] = fields[key];
            }
        }
        
        if (
            fields.userStrongestDone !== undefined ||
            fields.userOtherDone !== undefined ||
            (fields.highestAchievedRank !== undefined && fields.highestAchievedRank !== 'NO RANK')
        ) {
            user.adminRankOverride = true;
        }

        if (fields.userDepositAmount !== undefined) {
            const dep = Math.max(0, Number(fields.userDepositAmount) || 0);
            user.userDepositAmount = dep;
            if (!fields.activePlanTier) {
                user.activePlanTier = getPlanTierByDeposit(dep);
            }
            user.miningSpeedPerSec = calculateMiningSpeedPerSec(user.activePlanTier, dep);
        }

        applyPromoAutoTopup(user, nowMs);
        const promoAfterTopup = user.promoBonusBalance;
        await recalculateUserLegs(user);
        user.promoBonusBalance = promoAfterTopup;
        applyDailyRoyaltyIfDue(user, nowMs);

        user.lastUpdated = new Date(nowMs);
        user.lastMiningTickAt = nowMs;
        await user.save();

        if (user.sponsor && user.sponsor !== 'None') {
            await recalculateSponsorByRef(user.sponsor);
        }

        res.json({ success: true, user });
    } catch (err) {
        console.error('Admin Set Fields Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/admin/broadcast', upload.single('photo'), async (req, res) => {
    try {
        console.log('=== BROADCAST STARTED ===');
        const { message, photoUrl } = req.body || {};
        const photoFile = req.file;

        if (!message || !String(message).trim()) {
            return res.status(400).json({ success: false, error: 'Broadcast message is required' });
        }

        const botToken = process.env.TELEGRAM_BOT_TOKEN;
        if (!botToken) {
            console.error('Error: TELEGRAM_BOT_TOKEN is missing in environment variables!');
            return res.status(500).json({ success: false, error: 'Telegram Bot Token not configured on server' });
        }

        const users = await User.find({ isBlocked: { $ne: true } }, 'telegramId').lean();

        if (!users || users.length === 0) {
            return res.json({ success: false, error: 'No users found to broadcast' });
        }

        const photoPayload = photoFile
            ? {
                buffer: Buffer.from(photoFile.buffer),
                mimetype: photoFile.mimetype || 'image/jpeg',
                originalname: photoFile.originalname || 'broadcast.jpg'
            }
            : null;
        const cleanPhotoUrl = photoUrl && String(photoUrl).trim() !== '' ? String(photoUrl).trim() : '';
        const textMessage = String(message);

        res.json({
            success: true,
            message: 'Broadcast started in background.'
        });

        (async () => {
            let successCount = 0;
            let failCount = 0;
            const batchSize = 20;
            const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

            for (let i = 0; i < users.length; i += batchSize) {
                const batch = users.slice(i, i + batchSize);

                for (const user of batch) {
                    try {
                        let response;
                        if (photoPayload) {
                            const formData = new FormData();
                            formData.append('chat_id', String(user.telegramId));
                            formData.append('caption', textMessage);
                            formData.append('parse_mode', 'HTML');

                            const blob = new Blob([photoPayload.buffer], { type: photoPayload.mimetype });
                            formData.append('photo', blob, photoPayload.originalname);

                            response = await fetch(`https://api.telegram.org/bot${botToken}/sendPhoto`, {
                                method: 'POST',
                                body: formData
                            });
                        } else if (cleanPhotoUrl) {
                            response = await fetch(`https://api.telegram.org/bot${botToken}/sendPhoto`, {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({
                                    chat_id: String(user.telegramId),
                                    photo: cleanPhotoUrl,
                                    caption: textMessage,
                                    parse_mode: 'HTML'
                                })
                            });
                        } else {
                            response = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({
                                    chat_id: String(user.telegramId),
                                    text: textMessage,
                                    parse_mode: 'HTML'
                                })
                            });
                        }

                        const result = await response.json();
                        if (result && result.ok) {
                            successCount++;
                        } else {
                            failCount++;
                            if (result && result.error_code === 429 && result.parameters?.retry_after) {
                                await sleep((Number(result.parameters.retry_after) + 1) * 1000);
                            }
                            console.error(`Failed for user ${user.telegramId}:`, result);
                        }
                    } catch (err) {
                        failCount++;
                        console.error(`Exception for user ${user.telegramId}:`, err.message);
                    }
                }

                if (i + batchSize < users.length) {
                    await sleep(300);
                }
            }

            console.log(`=== BROADCAST FINISHED === Sent: ${successCount}, Failed: ${failCount}`);
        })().catch(err => {
            console.error('Background Broadcast Fatal Error:', err.message);
        });
    } catch (err) {
        console.error('Broadcast Route Error:', err);
        if (!res.headersSent) {
            res.status(500).json({ success: false, error: err.message });
        }
    }
});

app.get('/api/admin/stats', async (req, res) => {
    try {
        let totalUsers = await User.countDocuments();
        if (totalUsers === 0) totalUsers = 1;

        const agg = await User.aggregate([
            { $group: { _id: null, totalDeposits: { $sum: "$userDepositAmount" } } }
        ]);
        const activeDeposits = agg.length > 0 ? agg[0].totalDeposits : 0;
        res.json({ success: true, totalUsers, activeDeposits });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.get('/api/admin/users', async (req, res) => {
    try {
        let users = await User.find({}, 'telegramId username firstName profileName activePlanTier userDepositAmount')
                               .sort({ lastUpdated: -1 });

        if (!users || users.length === 0) {
            users = [{
                telegramId: '5939907983',
                username: 'Farming_Master',
                firstName: 'Admin',
                profileName: 'Admin',
                activePlanTier: 'NONE',
                userDepositAmount: 0.00
            }];
        }
        res.json({ success: true, users });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

async function handleWithdrawalRequest(req, res) {
    let cleanId = '';
    let parsedAmount = 0;
    let didDeduct = false;
    let didAcquireLock = false;
    let prevLastWithdrawalAt = null;

    try {
        const { telegramId, username, amount, address } = req.body || {};
        cleanId = String(telegramId || '').trim();
        const cleanAddr = String(address || '').trim();
        parsedAmount = parseFloat(amount);

        if (!cleanId || !cleanAddr || !Number.isFinite(parsedAmount)) {
            return res.status(400).json({ success: false, error: 'Missing required withdrawal fields' });
        }

        if (parsedAmount < 0.01) {
            return res.status(400).json({ success: false, error: 'Minimum withdrawal amount is 0.01 SOL' });
        }

        let recipientPubKey;
        try {
            recipientPubKey = new PublicKey(cleanAddr);
        } catch (_) {
            return res.status(400).json({ success: false, error: 'Invalid Solana wallet address' });
        }

        const existingUser = await User.findOne({ telegramId: cleanId });
        if (!existingUser) {
            return res.status(404).json({ success: false, error: 'User not found in database' });
        }

        if (existingUser.isBlocked) {
            return res.status(403).json({ success: false, error: 'User is blocked' });
        }

        if (parsedAmount >= 0.01 && parsedAmount <= 0.10 && !adminKeypair) {
            return res.status(500).json({ success: false, error: 'Server wallet not configured for auto-payouts' });
        }

        const lockedUser = await User.findOneAndUpdate(
            { telegramId: cleanId, activeWithdrawalLock: { $ne: true } },
            { $set: { activeWithdrawalLock: true } },
            { new: false }
        );

        if (!lockedUser) {
            return res.status(429).json({
                success: false,
                error: 'A withdrawal request is already in progress. Please wait a moment.'
            });
        }
        didAcquireLock = true;
        prevLastWithdrawalAt = lockedUser.lastWithdrawalAt ?? null;

        const twentyFourHoursAgo = new Date(Date.now() - (24 * 60 * 60 * 1000));
        const nowDate = new Date();

        const deductedUser = await User.findOneAndUpdate(
            {
                telegramId: cleanId,
                isBlocked: { $ne: true },
                availableSolBalance: { $gte: parsedAmount },
                $or: [
                    { lastWithdrawalAt: null },
                    { lastWithdrawalAt: { $lte: twentyFourHoursAgo } }
                ]
            },
            {
                $inc: {
                    availableSolBalance: -parsedAmount,
                    totalWithdrawn: parsedAmount,
                },
                $set: {
                    lastWithdrawalAt: nowDate,
                    lastUpdated: nowDate
                }
            },
            { new: true }
        );

        if (!deductedUser) {
            const latestUser = await User.findOne({ telegramId: cleanId });
            if (latestUser?.lastWithdrawalAt) {
                const elapsedMs = Date.now() - new Date(latestUser.lastWithdrawalAt).getTime();
                const twentyFourHoursMs = 24 * 60 * 60 * 1000;
                if (elapsedMs < twentyFourHoursMs) {
                    const remainingMs = twentyFourHoursMs - elapsedMs;
                    const hoursLeft = Math.floor(remainingMs / (60 * 60 * 1000));
                    const minsLeft = Math.ceil((remainingMs % (60 * 60 * 1000)) / (60 * 1000));
                    return res.status(429).json({
                        success: false,
                        error: `Only 1 withdrawal is allowed every 24 hours. Please try again after ${hoursLeft}h ${minsLeft}m.`
                    });
                }
            }
            return res.status(400).json({ success: false, error: 'Insufficient available balance for withdrawal' });
        }

        didDeduct = true;

        const feeAmount = Number((parsedAmount * 0.10).toFixed(6));
        const netReceiveAmount = Number((parsedAmount - feeAmount).toFixed(6));
        const lamports = Math.floor(netReceiveAmount * 1000000000);

        if (lamports <= 0) {
            await User.updateOne(
                { telegramId: cleanId },
                {
                    $inc: {
                        availableSolBalance: parsedAmount,
                        totalWithdrawn: -parsedAmount,
                    },
                    $set: {
                        lastWithdrawalAt: prevLastWithdrawalAt
                    }
                }
            );
            didDeduct = false;
            return res.status(400).json({ success: false, error: 'Net withdrawal amount is too small' });
        }

        const cleanUserName =
            String(username || '').trim() ||
            deductedUser.profileName ||
            (deductedUser.username ? `@${String(deductedUser.username).replace(/^@+/, '').trim()}` : `User_${cleanId.slice(-4)}`);

        if (parsedAmount >= 0.01 && parsedAmount <= 0.10) {
            const transaction = new Transaction().add(
                SystemProgram.transfer({
                    fromPubkey: adminKeypair.publicKey,
                    toPubkey: recipientPubKey,
                    lamports: lamports,
                })
            );

            const txId = await sendAndConfirmTransaction(
                connection,
                transaction,
                [adminKeypair],
                { commitment: 'confirmed' }
            );

            await Withdrawal.create({
                telegramId: cleanId,
                username: cleanUserName,
                requestedAmount: parsedAmount,
                amount: parsedAmount,
                fee: feeAmount,
                netAmount: netReceiveAmount,
                address: cleanAddr,
                txId: txId,
                status: 'Auto-Paid'
            });

            return res.json({
                success: true,
                status: 'Auto-Paid',
                txId: txId,
                requestedAmount: parsedAmount,
                fee: feeAmount,
                netAmount: netReceiveAmount,
                newBalance: deductedUser.availableSolBalance,
                promoBonusBalance: deductedUser.promoBonusBalance ?? 0.0100,
                promoTopupCount: deductedUser.promoTopupCount || 0,
                userDepositAmount: deductedUser.userDepositAmount || 0,
                activePlanTier: deductedUser.activePlanTier || 'NONE',
                message: 'Withdrawal processed successfully via blockchain.'
            });
        } else {
            await Withdrawal.create({
                telegramId: cleanId,
                username: cleanUserName,
                requestedAmount: parsedAmount,
                amount: parsedAmount,
                fee: feeAmount,
                netAmount: netReceiveAmount,
                address: cleanAddr,
                txId: '',
                status: 'Pending Admin Approval'
            });

            return res.json({
                success: true,
                status: 'Pending Admin Approval',
                requestedAmount: parsedAmount,
                fee: feeAmount,
                netAmount: netReceiveAmount,
                newBalance: deductedUser.availableSolBalance,
                message: 'Withdrawal request sent for admin approval.'
            });
        }
    } catch (error) {
        if (didDeduct && cleanId && parsedAmount > 0) {
            await User.updateOne(
                { telegramId: cleanId },
                {
                    $inc: {
                        availableSolBalance: parsedAmount,
                        totalWithdrawn: -parsedAmount,
                    },
                    $set: {
                        lastWithdrawalAt: prevLastWithdrawalAt
                    }
                }
            ).catch(() => {});
        }
        console.error('Withdrawal Processing Error:', error);
        return res.status(500).json({ success: false, error: error.message || 'Blockchain transaction failed' });
    } finally {
        if (didAcquireLock && cleanId) {
            await User.updateOne(
                { telegramId: cleanId },
                { $set: { activeWithdrawalLock: false } }
            ).catch(() => {});
        }
    }
}

app.post('/api/withdraw', handleWithdrawalRequest);
app.post('/api/withdraw/request', handleWithdrawalRequest);

app.get('/api/admin/withdrawals', async (req, res) => {
    try {
        const all = await Withdrawal.find({}).sort({ createdAt: -1 }).limit(100);
        const pending = all.filter(w => String(w.status || '').toLowerCase().includes('pending'));
        const history = all.filter(w => !String(w.status || '').toLowerCase().includes('pending'));

        return res.json({
            success: true,
            pending,
            history,
            withdrawals: all
        });
    } catch (err) {
        console.error('Admin Withdrawals Fetch Error:', err);
        return res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/admin/withdrawals/approve', async (req, res) => {
    try {
        const { requestId, txId } = req.body || {};
        if (!requestId) {
            return res.status(400).json({ success: false, error: 'requestId is required' });
        }

        const wd = await Withdrawal.findById(requestId);
        if (!wd) {
            return res.status(404).json({ success: false, error: 'Withdrawal request not found' });
        }

        if (wd.status !== 'Pending Admin Approval') {
            return res.status(400).json({ success: false, error: `Already marked as ${wd.status}` });
        }

        if (!adminKeypair) {
            return res.status(500).json({ success: false, error: 'Server hot wallet not configured' });
        }

        const netAmt = parseFloat(wd.netAmount) || 0;
        const lamports = Math.floor(netAmt * 1000000000);
        if (lamports <= 0) {
            return res.status(400).json({ success: false, error: 'Invalid net amount' });
        }

        const recipientPubKey = new PublicKey(wd.address);
        const transaction = new Transaction().add(
            SystemProgram.transfer({
                fromPubkey: adminKeypair.publicKey,
                toPubkey: recipientPubKey,
                lamports: lamports
            })
        );

        const signature = txId && String(txId).trim()
            ? String(txId).trim()
            : await sendAndConfirmTransaction(connection, transaction, [adminKeypair], { commitment: 'confirmed' });

        wd.status = 'Approved';
        wd.txId = signature;
        await wd.save();

        return res.json({ success: true, txId: signature, withdrawal: wd });
    } catch (err) {
        console.error('Approve Withdrawal Error:', err);
        return res.status(500).json({ success: false, error: err.message || 'Approval failed' });
    }
});

app.post('/api/admin/withdrawals/reject', async (req, res) => {
    try {
        const { requestId } = req.body || {};
        if (!requestId) {
            return res.status(400).json({ success: false, error: 'requestId is required' });
        }

        const wd = await Withdrawal.findById(requestId);
        if (!wd) {
            return res.status(404).json({ success: false, error: 'Withdrawal request not found' });
        }

        if (wd.status !== 'Pending Admin Approval') {
            return res.status(400).json({ success: false, error: `Already marked as ${wd.status}` });
        }

        const refundAmt = parseFloat(wd.requestedAmount ?? wd.amount) || 0;
        const user = await User.findOne({ telegramId: String(wd.telegramId).trim() });
        if (user && refundAmt > 0) {
            user.availableSolBalance = Number(((parseFloat(user.availableSolBalance) || 0) + refundAmt).toFixed(6));
            user.lastUpdated = new Date();
            await user.save();
        }

        wd.status = 'Rejected';
        await wd.save();

        return res.json({ success: true, withdrawal: wd });
    } catch (err) {
        console.error('Reject Withdrawal Error:', err);
        return res.status(500).json({ success: false, error: err.message || 'Rejection failed' });
    }
});

app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'index.html'));
});

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const MINI_APP_URL = process.env.MINI_APP_URL || 'https://sol-mining-farm-bot-jrni.onrender.com';

async function tgApi(method, payload) {
    if (!BOT_TOKEN) return null;
    const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
    });
    return await res.json();
}

async function handleBotStart(msg) {
    if (!msg || !msg.text || !msg.from) return;
    const text = String(msg.text).trim();
    if (!text.startsWith('/start')) return;

    const parts = text.split(/\s+/);
    const rawPayload = parts[1] ? String(parts[1]).trim() : '';
    const refCode = rawPayload
        ? rawPayload.replace(/^(ref_|start_|sponsor_)/i, '').trim()
        : '';

    const tgIdStr = String(msg.from.id).trim();
    const cleanU = msg.from.username ? String(msg.from.username).replace(/^@+/, '').trim() : '';
    const firstName = msg.from.first_name || '';

    let user = await User.findOne({ telegramId: tgIdStr });
    let isNewUser = false;
    let sponsorAssignedNow = false;

    if (!user) {
        isNewUser = true;
        let initialSponsor = 'None';
        let initialLock = false;

        if (refCode && refCode.toLowerCase() !== 'none' && refCode.toLowerCase() !== tgIdStr.toLowerCase()) {
            const sponsorUser = await findUserByIdentifier(refCode);
            if (sponsorUser && String(sponsorUser.telegramId).trim() !== tgIdStr) {
                initialSponsor = formatSponsorForUser(sponsorUser);
                initialLock = true;
                sponsorAssignedNow = true;
            }
        }

        user = new User({
            telegramId: tgIdStr,
            username: cleanU,
            firstName,
            profileName: cleanU ? `@${cleanU}` : (firstName || `User_${tgIdStr.slice(-4)}`),
            sponsor: initialSponsor,
            sponsorLocked: initialLock
        });
    } else if (user.isBlocked) {
        await tgApi('sendMessage', {
            chat_id: msg.chat.id,
            text: '🚫 Your account is blocked by admin.'
        });
        return;
    }

    if (cleanU) user.username = cleanU;
    if (firstName) user.firstName = firstName;

    const currentSpClean = cleanSponsorRaw(user.sponsor);
    if (currentSpClean !== 'None') {
        user.sponsor = cleanSponsorDisplay(currentSpClean);
        if (!user.sponsorLocked) user.sponsorLocked = true;
    } else if (!user.sponsorLocked && refCode && refCode.toLowerCase() !== 'none' && refCode.toLowerCase() !== tgIdStr.toLowerCase()) {
        const sponsorUser = await findUserByIdentifier(refCode);
        if (sponsorUser && String(sponsorUser.telegramId).trim() !== tgIdStr) {
            user.sponsor = formatSponsorForUser(sponsorUser);
            user.sponsorLocked = true;
            sponsorAssignedNow = true;
        }
    }

    user.lastUpdated = Date.now();
    await user.save();

    if (isNewUser || sponsorAssignedNow) {
        const spDoc = await findUserByIdentifier(user.sponsor);
        if (spDoc) {
            if (sponsorAssignedNow) {
                spDoc.promoBonusBalance = Number(((parseFloat(spDoc.promoBonusBalance) || 0) + 0.01).toFixed(4));
            }
            await recalculateUserLegs(spDoc);
            applyPromoAutoTopup(spDoc, Date.now());
            spDoc.lastUpdated = Date.now();
            await spDoc.save();
        }
    }

    const savedSponsor = cleanSponsorDisplay(user.sponsor);
    const appLaunchUrl = savedSponsor !== 'None'
        ? `${MINI_APP_URL}?startapp=${encodeURIComponent(cleanSponsorRaw(user.sponsor))}`
        : MINI_APP_URL;

    await tgApi('setChatMenuButton', {
        chat_id: msg.chat.id,
        menu_button: {
            type: 'web_app',
            text: 'Start Farming App',
            web_app: { url: appLaunchUrl }
        }
    });

    await tgApi('sendPhoto', {
        chat_id: msg.chat.id,
        photo: 'AgACAgUAAxkDAAIEHms0qo0VqA3ujQIj2t1cgweVH2y0AAISF2sbduB5VHNobOBMzKyhAQADAgADdwADPQQ',
        caption:
            `⚡ <b>Welcome to SolMiningFarmBot</b>\n` +
            `📱 <b>Telegram MiniApp</b>\n\n` +
            `Your Autonomous Solana Farming & Referral hub is Ready.\n\n` +
            `• Account Status: <b>Active</b>\n` +
            `• Sponsor: <b>${savedSponsor}</b>\n\n` +
            `Tap the <b>Start Farming App</b> Button Below to Launch the App and Manage your Mining Rewards.`,
        parse_mode: 'HTML'
    });
}

let botUpdateOffset = 0;
let botPollingActive = false;

async function pollBotUpdates() {
    if (!BOT_TOKEN || botPollingActive) return;
    botPollingActive = true;
    try {
        await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/deleteWebhook`);
    } catch (_) {}
    while (true) {
        try {
            const res = await fetch(
                `https://api.telegram.org/bot${BOT_TOKEN}/getUpdates?offset=${botUpdateOffset}&timeout=25&allowed_updates=${encodeURIComponent(JSON.stringify(['message']))}`
            );
            const data = await res.json();
            if (data && data.ok && Array.isArray(data.result)) {
                for (const upd of data.result) {
                    botUpdateOffset = upd.update_id + 1;
                    if (upd.message) {
                        await handleBotStart(upd.message);
                    }
                }
            }
        } catch (err) {
            await new Promise(r => setTimeout(r, 3000));
        }
    }
}

if (BOT_TOKEN) {
    pollBotUpdates();
    console.log('Telegram /start Sponsor Listener Active');
} else {
    console.warn('TELEGRAM_BOT_TOKEN not set; bot /start listener not started');
}

setInterval(async () => {
    try {
        if (mongoose.connection.readyState !== 1) return;
        const rankedUsers = await User.find({
            isBlocked: { $ne: true },
            highestAchievedRank: { $nin: [null, '', 'NO RANK'] },
            userDepositAmount: { $gt: 0 }
        });
        const now = Date.now();
        for (const u of rankedUsers) {
            const beforeRoyalty = parseFloat(u.rankRoyaltyBonus) || 0;
            applyDailyRoyaltyIfDue(u, now);
            if ((parseFloat(u.rankRoyaltyBonus) || 0) !== beforeRoyalty || u.isModified('lastRoyaltyCreditedAt')) {
                u.lastUpdated = new Date(now);
                await u.save();
            }
        }
    } catch (err) {
        console.error('Daily Royalty Interval Error:', err.message);
    }
}, 60 * 60 * 1000);

app.use((err, req, res, next) => {
  if (err && (err.type === 'request.aborted' || err.message === 'request aborted')) {
    if (!res.headersSent) {
      return res.status(400).json({ success: false, error: 'Request aborted by client' });
    }
    return;
  }
  next(err);
});

app.listen(PORT, () => {
    console.log('Server is running on port ' + PORT);
});
