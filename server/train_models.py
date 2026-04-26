# ============================================
# FundsNest - Complete Multi-Dataset Training
# ============================================

import os
import joblib
import numpy as np
import pandas as pd

from sklearn.model_selection import train_test_split
from sklearn.preprocessing import StandardScaler, LabelEncoder
from sklearn.ensemble import RandomForestRegressor, RandomForestClassifier
from sklearn.metrics import accuracy_score, f1_score, r2_score


import os

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.abspath(os.path.join(BASE_DIR, ".."))

DATA_DIR = os.path.join(PROJECT_ROOT, "data")
MODEL_DIR = os.path.join(PROJECT_ROOT, "models", "ml")

os.makedirs(MODEL_DIR, exist_ok=True)

STARTUP_PATH = os.path.join(DATA_DIR, "startupdata.csv")
FUNDING_PATH = os.path.join(DATA_DIR, "startup_funding.csv")
VC_PATH = os.path.join(DATA_DIR, "investments_VC.csv")

# ================================
# HELPERS
# ================================
def clean_columns(df):
    df.columns = (
        df.columns.astype(str)
        .str.strip()
        .str.lower()
        .str.replace(" ", "_", regex=False)
        .str.replace("-", "_", regex=False)
    )
    return df


def find_first_existing(df, candidates, default=None):
    for col in candidates:
        if col in df.columns:
            return col
    return default


def ensure_company_name(df):
    name_col = find_first_existing(df, ["company_name", "startup_name", "name", "company", "startup"])
    if not name_col:
        raise ValueError(f"Could not find company name column. Available columns: {list(df.columns)}")
    if name_col != "company_name":
        df = df.rename(columns={name_col: "company_name"})
    df["company_name"] = df["company_name"].astype(str).str.strip().str.lower()
    return df


# ================================
# LOAD & MERGE
# ================================
def load_and_merge():
    print("Loading datasets...")
    print("Startup path :", STARTUP_PATH)
    print("Funding path :", FUNDING_PATH)
    print("VC path      :", VC_PATH)

    startup = pd.read_csv(STARTUP_PATH)
    funding = pd.read_csv(FUNDING_PATH)
    vc = pd.read_csv(VC_PATH,encoding="latin1")

    startup = clean_columns(startup)
    funding = clean_columns(funding)
    vc = clean_columns(vc)

    startup = ensure_company_name(startup)
    funding = ensure_company_name(funding)
    vc = ensure_company_name(vc)

    # Merge startup + funding
    df = pd.merge(startup, funding, on="company_name", how="left", suffixes=("", "_fund"))

    # VC aggregation
    investor_col = find_first_existing(vc, ["investor_name", "investor", "investors"])
    if investor_col:
        vc_group = vc.groupby("company_name")[investor_col].count().reset_index()
        vc_group = vc_group.rename(columns={investor_col: "num_investors"})
    else:
        vc_group = vc.groupby("company_name").size().reset_index(name="num_investors")

    df = pd.merge(df, vc_group, on="company_name", how="left")
    df["num_investors"] = df["num_investors"].fillna(0)

    print("Merged dataset shape:", df.shape)
    print("Columns:", df.columns.tolist())

    return df


# ================================
# FEATURE ENGINEERING
# ================================
def preprocess(df):
    print("Processing features...")

    # Funding goal
    funding_col = find_first_existing(
        df,
        ["fundinggoal", "funding_goal", "funding_total_usd", "funding_total", "raised_amount_usd", "amount"]
    )
    if funding_col is None:
        raise ValueError("No funding column found in merged dataset.")
    if funding_col != "funding_goal":
        df = df.rename(columns={funding_col: "funding_goal"})

    # Revenue
    revenue_col = find_first_existing(df, ["revenue", "annual_revenue", "estimated_revenue"])
    if revenue_col and revenue_col != "revenue":
        df = df.rename(columns={revenue_col: "revenue"})

    # Domain
    domain_col = find_first_existing(df, ["domain", "category_code", "industry", "sector"])
    if domain_col and domain_col != "domain":
        df = df.rename(columns={domain_col: "domain"})

    # Risk
    risk_col = find_first_existing(df, ["risklevel", "risk_level", "risk"])
    if risk_col and risk_col != "risklevel":
        df = df.rename(columns={risk_col: "risklevel"})

    # Existing useful numeric columns
    startup_score_col = find_first_existing(df, ["startupscore", "startup_score", "score"])
    confidence_col = find_first_existing(df, ["confidencescore", "confidence_score", "confidence"])

    # Clean numeric values
    df["funding_goal"] = pd.to_numeric(df["funding_goal"], errors="coerce").fillna(0)

    if "revenue" in df.columns:
        df["revenue"] = pd.to_numeric(df["revenue"], errors="coerce").fillna(0)
    else:
        # fallback target if revenue absent
        df["revenue"] = (df["funding_goal"] * 1.5).clip(lower=0)

    # ================================
# FIX: Add variation to synthetic features
# ================================

    if startup_score_col:
        df["startupScore"] = pd.to_numeric(df[startup_score_col], errors="coerce").fillna(50)
    else:
        df["startupScore"] = (
            30 +
            np.random.randint(0, 40, size=len(df)) +
            (df["num_investors"] * 2)
        ).clip(30, 95)

    if confidence_col:
        df["confidenceScore"] = pd.to_numeric(df[confidence_col], errors="coerce").fillna(50)
    else:
        df["confidenceScore"] = (
            40 +
            np.random.randint(0, 50, size=len(df))
        ).clip(40, 95)


    # Real-ish engineered features from available data
    df["teamSize"] = np.random.randint(2, 15, size=len(df))
    df["marketSize"] = np.maximum(df["funding_goal"] * 10, 100000)
    # 🔥 FIX: add randomness so model learns it
    df["founderExperience"] = (
        np.random.randint(1, 12, size=len(df))
    )

    # Product stage from funding amount
    df["productStage"] = np.select(
        [
            df["funding_goal"] < 100000,
            df["funding_goal"] < 1000000,
            df["funding_goal"] < 10000000,
            df["funding_goal"] >= 10000000,
        ],
        ["idea", "prototype", "mvp", "growth"],
        default="idea",
    )

    # Domain / risk fill
    if "domain" not in df.columns:
        df["domain"] = "other"
    df["domain"] = df["domain"].astype(str).replace({"0": "other"}).fillna("other")

    if "risklevel" not in df.columns:
        df["risklevel"] = np.select(
            [df["funding_goal"] < 100000, df["funding_goal"] < 1000000],
            ["High", "Medium"],
            default="Low",
        )
    df["risklevel"] = df["risklevel"].astype(str).replace({"0": "Medium"}).fillna("Medium")

    # Success target
    if "success" not in df.columns:
        status_col = find_first_existing(df, ["status"])
        if status_col:
            df["success"] = df[status_col].astype(str).str.lower().isin(["acquired", "ipo", "operating", "active"]).astype(int)
        else:
            df["success"] = (
                (df["revenue"] > df["funding_goal"]) |
                (df["num_investors"] >= 2) |
                (df["startupScore"] > 70) |
                (df["confidenceScore"] > 75) |
                (df["founderExperience"] > 5)
            ).astype(int)
    df["success"] = pd.to_numeric(df["success"], errors="coerce").fillna(0).astype(int)

    # Encoders
    risk_le = LabelEncoder()
    domain_le = LabelEncoder()

    df["riskLevel_enc"] = risk_le.fit_transform(df["risklevel"].astype(str))
    df["domain_enc"] = domain_le.fit_transform(df["domain"].astype(str))

    stage_map = {
        "idea": 1,
        "prototype": 2,
        "mvp": 3,
        "growth": 4,
        "scale": 5,
        "scaling": 5,
    }
    df["productStage_enc"] = df["productStage"].astype(str).str.lower().map(stage_map).fillna(2).astype(int)

    # Log features
    df["fundingGoal_log"] = np.log10(df["funding_goal"].clip(lower=1000))
    df["marketSize_log"] = np.log10(df["marketSize"].clip(lower=100000))

    return df, risk_le, domain_le, stage_map


# ================================
# BUILD FEATURES
# ================================
def build_features(df):
    features = [
        "fundingGoal_log",
        "teamSize",
        "marketSize_log",
        "founderExperience",
        "productStage_enc",
        "startupScore",
        "confidenceScore",
        "riskLevel_enc",
        "domain_enc",
    ]

    X = df[features].copy()
    y_revenue = df["revenue"].copy()
    y_success = df["success"].copy()

    return X, y_revenue, y_success, features


# ================================
# TRAIN
# ================================
def train():
    df = load_and_merge()
    df, risk_le, domain_le, stage_map = preprocess(df)
    X, y_revenue, y_success, features = build_features(df)

    print("\nTraining rows:", len(df))
    print("Success distribution:")
    print(y_success.value_counts(dropna=False))

    X_train, X_test, y_rev_train, y_rev_test, y_suc_train, y_suc_test = train_test_split(
        X, y_revenue, y_success, test_size=0.2, random_state=42, stratify=y_success if y_success.nunique() > 1 else None
    )

    scaler = StandardScaler()
    X_train_sc = scaler.fit_transform(X_train)
    X_test_sc = scaler.transform(X_test)

    print("\nTraining Revenue Model...")
    rev_model = RandomForestRegressor(n_estimators=200, random_state=42)
    rev_model.fit(X_train_sc, y_rev_train)
    rev_pred = rev_model.predict(X_test_sc)
    print("Revenue R2:", round(r2_score(y_rev_test, rev_pred), 4))

    print("\nTraining Success Model...")
    suc_model = RandomForestClassifier(n_estimators=200, random_state=42)
    suc_model.fit(X_train_sc, y_suc_train)
    suc_pred = suc_model.predict(X_test_sc)
    print("Success Accuracy:", round(accuracy_score(y_suc_test, suc_pred), 4))
    print("Success F1:", round(f1_score(y_suc_test, suc_pred, zero_division=0), 4))

    # Final full-data models
    scaler_full = StandardScaler()
    X_full_sc = scaler_full.fit_transform(X)

    final_rev = RandomForestRegressor(n_estimators=200, random_state=42)
    final_suc = RandomForestClassifier(n_estimators=200, random_state=42)

    final_rev.fit(X_full_sc, y_revenue)
    final_suc.fit(X_full_sc, y_success)

    joblib.dump(final_rev, os.path.join(MODEL_DIR, "revenue_model.joblib"))
    joblib.dump(final_suc, os.path.join(MODEL_DIR, "success_model.joblib"))
    joblib.dump(scaler_full, os.path.join(MODEL_DIR, "scaler.joblib"))
    joblib.dump(risk_le, os.path.join(MODEL_DIR, "risk_encoder.joblib"))
    joblib.dump(domain_le, os.path.join(MODEL_DIR, "domain_encoder.joblib"))
    joblib.dump(stage_map, os.path.join(MODEL_DIR, "stage_map.joblib"))
    joblib.dump(features, os.path.join(MODEL_DIR, "features.joblib"))

    print(f"\nModels saved in: {MODEL_DIR}")
    print("Training complete.")


if __name__ == "__main__":
    train()