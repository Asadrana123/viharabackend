const mongoose = require("mongoose");
const { LOAN_TYPES } = require("../../config/financing");
function slugify(str) {
    return String(str || "")
        .toLowerCase()
        .trim()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
}
const productSchema = new mongoose.Schema({
    // ============================================
    // CORE AUCTION & PROPERTY FIELDS
    // ============================================
    productName: {
        type: String,
        required: true,
    },
    auctionStartDate: {
        type: Date,
        required: false,
    },
    auctionEndDate: {
        type: Date,
        required: false,
    },
    // The auction round currently running (or last run) for this property.
    // Auction dates, prices and the current bid above are that round's live
    // values; past rounds live in auctionRoundModel.
    currentRoundId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "AuctionRound",
        default: null
    },
    reservePrice: {
        type: Number,
        required: true,
    },
    minIncrement: {
        type: Number,
        required: true,
    },
    emd: {
        type: Number,
        required: true,
    },
    commission: {
        type: Number,
        required: true,
    },
    startBid: {
        type: Number,
        required: true,
    },
    currentBid: {
        type: Number,
        default: function () {
            return this.startBid;
        }
    },
    currentBidder: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "userModel",
        default: null
    },
    propertyDescription: {
        type: String,
        required: true,
    },
    assetType: {
        type: String,
        enum: ['Reo Bank Owned', 'Foreclosure Homes', 'Short Sale'],
        required: false,
    },
    propertyType: {
        type: String,
        enum: ['Single Family', 'Condo, Townhouse, other single unit', 'Multi-family', 'Land'],
        required: true,
    },
    // What buyers may see of this property's financing (Manage Listings → Financing). Off = cash only.
    // Written only by services/property/financingService.js; partners, rates and notes live in propertyFinancingModel,
    // because this document goes out on public endpoints.
    financing: {
        enabled: { type: Boolean, default: false },
        loans: {
            type: [{
                _id: false,
                loanType: { type: String, enum: LOAN_TYPES },
                name: String,       // "Rental loan (DSCR)"
                nameEs: String,     // "other" only; the website translates the rest
                minDownPct: Number, // null = not filled in
                apply: Boolean,     // true = the partner has its own application: the deal form sends financing buyers there
            }],
            default: [],
        },
    },
    // What this home can qualify for, from the financing playbook (set in Manage Listings → Financing, internal):
    // cash_bridge_only = needs major work, a regular home loan won't fund it; dscr_ready = rental (DSCR) loan;
    // owner_ready = home loan for an owner-occupant. Drives the advisor flag loan_buyer_on_cash_only_home.
    financeability: {
        type: String,
        enum: ['cash_bridge_only', 'dscr_ready', 'owner_ready', 'unknown'],
        default: 'unknown',
    },
    occupancyStatus: {
        type: String,
        enum: ['Vacant', 'Occupied', 'Reported Vacant'],
        required: false,
    },
    street: {
        type: String,
        required: true,
    },
    city: {
        type: String,
        required: true,
    },
    // Optional — most market data listings don't show the county.
    county: {
        type: String,
        default: null,
    },
    state: {
        type: String,
        required: true,
    },
    zipCode: {
        type: String,
        required: true,
    },
    beds: {
        type: Number,
        required: true,
    },
    baths: {
        type: Number,
        required: true,
    },
    squareFootage: {
        type: Number,
        required: true,
    },
    lotSize: {
        type: Number,
        required: true,
    },
    yearBuilt: {
        type: Number,
        required: true,
    },
    monthlyHOADues: {
        type: Number,
        required: true,
    },
    apn: {
        type: String,
        required: true,
    },
    eventID: {
        type: String,
        required: true,
    },
    trusteeSaleNumber: {
        type: String,
        required: true,
    },
    image: {
        type: String,
        required: false,
    },
    otherImages: [
        {
            type: String,
        }
    ],
    onlineOrInPerson: {
        type: String,
        enum: ['Online', 'In Person'],
        required: true,
    },
    bidderEmails: [
        {
            type: String,
        }
    ],
    threeDTourId: {
        type: String,
        required: false,
        default: null
    },
    threeDTourMetadata: {
        title: {
            type: String,
            default: null
        },
        description: {
            type: String,
            default: null
        },
        isActive: {
            type: Boolean,
            default: true
        }
    },
    status: {
        type: String,
        enum: ['active', 'sold', 'cancelled', 'pending'],
        default: 'active'
    },
    // Archived by an admin: the property, its leads and its auction
    // registrations leave the admin tabs' main lists and show only under "Archived".
    archived: {
        type: Boolean,
        default: false
    },
    archivedAt: {
        type: Date,
        default: null
    },
    featured: {
        type: Boolean,
        default: false
    },
    // A property can be assigned to MULTIPLE sellers. Each id refers to a
    // userModel document that has been promoted to (or already is) a 'seller'.
    // A non-admin user may open a property's bids page only if their id is in
    // this array (enforced by the sellerController access filter).
    sellerIds: [
        {
            type: mongoose.Schema.Types.ObjectId,
            ref: "userModel"
        }
    ],

    // The bank that owns this property (one per property). Admin-only — lets
    // the admin pages group leads, buyer matches and registrations by bank.
    bankId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "bankModel",
        default: null
    },

    // ============================================
    // COORDINATES (For Map Display - CoreLogic Integration)
    // Priority: Parcel > Block > City Approximation
    // ============================================
    coordinates: {
        parcel: {
            lat: {
                type: Number,
                required: false
            },
            lng: {
                type: Number,
                required: false
            }
        },
        block: {
            lat: {
                type: Number,
                required: false
            },
            lng: {
                type: Number,
                required: false
            }
        },
        // Tracks which coordinate source was used as primary
        sourceData: {
            type: String,
            enum: ['parcel', 'block', 'city'],
            default: 'city'
        },
        lastUpdated: {
            type: Date,
            default: Date.now
        }
    },

    // ============================================
    // PROPERTY DETAILS (PropertyDescription, PropertyAmenities)
    // ============================================
    propertyDetails: {
        // ============================================
        // INTERIOR DETAILS
        // ============================================
        interiorDetails: {
            bedroomsBathrooms: [String],  // ["5 Bedrooms", "6 Bathrooms", "4 Full bathrooms", "2 Half bathrooms"]
            masterBathroom: [String],  // ["Double sinks", "Jetted tub", "Separate shower"]
            rooms: [String],  // ["Large living room"]
            heating: [String],  // ["Natural Gas, Zoned"]
            cooling: [String],  // ["Electric, Zoned"]
            interiorFeatures: [String]  // ["High Ceilings", "Master Bedroom on first floor", "Flooring: Tile, Carpet, Wood", "2 fireplaces", "4,906 interior livable area", "2 stories"]
        },

        // ============================================
        // EXTERIOR DETAILS
        // ============================================
        exteriorDetails: {
            parking: [String],  // ["3 Total spaces", "Attached garage, circular driveway", "Double-wide driveway"]
            lotFeatures: [String],  // ["0.53 Acres Lot size", "Corner Lot", "Near Golf Course"]
            exteriorFeatures: [String],  // ["In ground Private Pool", "Private Spa"]
            constructionFeatures: [String]  // ["Single Family home", "Traditional Architectural style", "Composition roof", "Slab foundation", "Brick, Wood siding"]
        },

        // ============================================
        // COMMUNITY
        // ============================================
        community: {
            communityInfo: [String],  // ["Kings Point Village Sec 04 subdivision", "Kingwood region"]
            hoa: [String]  // ["HOA community", "$680 annual HOA fee"]
        }
    },
    // ============================================
    // LISTING AGENT INFO (ListingAgentInfo)
    // ============================================
    listingAgent: {
        name: String,
        company: String,
        phone: String,
        email: String,
        licenseNumber: String,
        image: String,
        brokerPhone: String,
        profileUrl: String
    },

    // ============================================
    // INVESTMENT CALCULATOR DATA
    // ============================================
    investmentData: {
        // Valuation (PropertyValuation component)
        valuation: {
            ViharaValue: Number,  // Propstream: 961,000
            highRange: Number,  // ATTOM: 1,119,540
            lowRange: Number,  // ATTOM: 844,565
            confidenceScore: Number,  // 86
            evaluatedDate: Date
        },

        // Rental (RevenueSection component)
        rental: {
            estimatedMonthlyRent: Number,  // 6,457
            estimatedAnnualRent: Number,  // 77,484
            rentalValue: Number,  // 6,457 (display value)
            highRange: Number,
            lowRange: Number,
            averageRentalTrend: Number,  // % change
            vacancyRate: Number  // 8%
        },

        // Tax (TaxCalculator component)
        taxData: {
            annualPropertyTax: Number,  // 24,384.52
            assessedValue: Number,  // 1,041,771
            assessmentYear: Number,  // 2025
            landValue: Number,  // 176,400
            improvementValue: Number  // 865,371
        },

        // Comparables (ComparablesSection component)
        comparables: [
            {
                address: String,
                beds: Number,
                baths: Number,
                sqft: Number,
                salePrice: Number,
                pricePerSqft: Number,
                saleDate: Date
            }
        ],

        // Price History (PriceTaxHistory component)
        priceHistory: [
            {
                year: Number,
                event: String,  // "Listed", "Sold"
                price: Number,
                pricePerSqft: Number
            }
        ],

        // Tax History (PriceTaxHistory component)
        taxHistory: [
            {
                year: Number,
                propertyTax: Number,
                taxChange: String,
                taxAssessment: Number,
                assessmentChange: String
            }
        ]
    },

    // ============================================
    // MARKET INSIGHTS (MarketTrendsTab component)
    // ============================================
    marketInsights: {
        medianListPrice: Number,
        medianSoldPrice: Number,
        daysOnMarket: Number,
        salesListPrice: Number,  // 101.3 (percentage)
        trends: {
            listPrice: String,  // "up", "down", "stable"
            soldPrice: String,
            daysOnMarket: String,
            salesRatio: String
        }
    },

    // ============================================
    // SCHOOLS & NEIGHBORHOOD (SchoolNeighborhoodTab)
    // ============================================
    schools: {
        public: [
            {
                name: String,
                rating: String,  // "1/10"
                grades: String,  // "PK-6"
                distance: String  // "0.34 mi"
            }
        ],
        private: [
            {
                name: String,
                rating: String,
                grades: String,
                distance: String
            }
        ]
    },

    walkScores: {
        walkScore: Number,  // 67
        transitScore: Number,  // 49
        bikeScore: Number  // 40
    },

    // ============================================
    // COMPARABLE MARKET DATA (ComparableMarketTab)
    // ============================================
    comparableMarket: [
        {
            address: String,
            listPrice: Number,
            listDate: String,
            soldPrice: Number,
            soldDate: String,
            beds: Number,
            baths: Number,
            sqft: Number,
            pricePerSqft: String
        }
    ],

    // ============================================
    // AREA STATISTICS (AreaStatistics component)
    // ============================================
    areaStatistics: {
        property: {
            address: String,
            beds: Number,
            baths: Number,
            sqft: Number
        },
        areaStats: {
            zip: {
                population: Number,
                populationDensity: Number,
                peoplePerHousehold: Number,
                medianAge: Number,
                medianHouseholdIncome: Number,
                averageIncome: Number
            },
            city: {
                population: Number,
                populationDensity: Number,
                peoplePerHousehold: Number,
                medianAge: Number,
                medianHouseholdIncome: Number,
                averageIncome: Number
            },
            county: {
                population: String,
                populationDensity: Number,
                peoplePerHousehold: Number,
                medianAge: Number,
                medianHouseholdIncome: Number,
                averageIncome: Number
            },
            national: {
                population: String,
                populationDensity: Number,
                peoplePerHousehold: Number,
                medianAge: Number,
                medianHouseholdIncome: Number,
                averageIncome: Number
            }
        }
    },
    isTestProperty: {
        type: Boolean,
        default: false
    },
    allowedTestUsers: {
        type: [String],
        default: []
    },
     availableAreas: {
        type: [String],
        enum: ['Exterior', 'Kitchen', 'Bathroom', 'Living Room', 'Bedroom'],
        default: []
    },
    slug: {
        type: String,
        unique: true,
        sparse: true,   // many docs without a slug won't collide on null
        lowercase: true,
        trim: true,
        index: true
    },
    showOnAuctions: {
        type: Boolean,
        default: false
    },
    isLandingPage: {
        type: Boolean,
        default: false
    },
    auctionEventLabel: {
        type: String,
        default: ""     // empty = no banner
    },
    // Per-landing-page Brevo list override, set by admin in Manage Listings.
    // When this is a positive Brevo list id, leads registering on this property's
    // /auction/:slug page sync to THIS list instead of the shared
    // BREVO_PROPERTY_LIST_ID. null = use the shared default list.
    brevoListId: {
        type: Number,
        default: null
    },
    // The Brevo list for ADMIN-TRIGGERED OUTBOUND SMS campaigns on this
    // property (Outbound admin feature, set in Manage Listings). Separate
    // from brevoListId above, which is the INBOUND registrant nurture list
    // for people who registered on this property's /auction/:slug page.
    // null = this property isn't set up for outbound SMS yet — the Outbound
    // admin UI shows that clearly and refuses to launch a campaign for it.
    // There is no shared/fallback list; each property needs its own.
    brevoOutboundSmsListId: {
        type: Number,
        default: null
    },
    // Backend property email sequence (propertyEmailService). When true (and
    // PROPERTY_EMAILS_ENABLED=true), this property's signups and registrations
    // get the Brevo templates (E1, R1, R2, PT1) instead of the old emails.
    // Off by default so live properties on the interim setup are untouched.
    emailSequenceEnabled: {
        type: Boolean,
        default: false
    },

    // ============================================
    // MARKETING ENGINE
    // ============================================
    // Who the property is marketed to. Suggested by buyerTypeService (plain
    // rules) and confirmed by the admin in the Marketing Engine tab before a run.
    // null = not confirmed yet; the engine refuses to run until it is set.
    buyerType: {
        type: String,
        enum: ['investor', 'owner-occupant', 'retail', null],
        default: null
    },
    // Internal monthly rent estimate in dollars (not the source's rent estimate
    // stored under investmentData.rental).
    rentEstimate: {
        type: Number,
        default: null
    },
    // Internal repair cost estimate in dollars. 0 = no repairs needed.
    rehabEstimate: {
        type: Number,
        default: null
    },
    // Short, verified property features the ads may state as facts.
    features: {
        type: [String],
        default: []
    },
    // Owner-occupant / retail copy may not mention mortgage financing,
    // contingencies or closing mechanics until this is true.
    financingTermsConfirmed: {
        type: Boolean,
        default: false
    },

    // ============================================
    // MARKET DATA SYNC (weekly background refresh)
    // ============================================
    // Set by the Property Importer (or the one-time link script / the admin's
    // "Market data link" field). The weekly job re-reads the listing and refreshes
    // only market data — never fields the admin edits in Manage Listings.
    marketSync: {
        // Canonical market data listing URL. null = this property is not synced.
        url: { type: String, default: null, trim: true },
        // Admin pause switch. false = the weekly job skips this property.
        enabled: { type: Boolean, default: true },
        // This property's fixed -2%..+2% shift for every market data money figure
        // (see priceTweakService). Set once, reused on every sync.
        tweakPercent: { type: Number, default: null, min: -2, max: 2 },
        // Fixed 10-12% uplift on the list price, used for the estimated value
        // when the listing has no estimate of its own. Set once, reused on every sync.
        estimateUpliftPercent: { type: Number, default: null, min: 10, max: 12 },
        lastSyncedAt: { type: Date, default: null },
        lastStatus: { type: String, enum: ["success", "failed", null], default: null },
        lastError: { type: String, default: null },
        // the source's own listing status (FOR_SALE, PENDING, RECENTLY_SOLD, ...).
        marketStatus: { type: String, default: null },
        // Set when marketStatus changes between syncs; cleared when the admin
        // dismisses it in Manage Listings or answers the Slack alert
        // (marketStatusWatchService). Nothing else changes automatically.
        statusAlert: {
            type: new mongoose.Schema(
                { from: String, to: String, detectedAt: Date, slackChannel: String, slackTs: String },
                { _id: false }
            ),
            default: null
        },
        // The last status posted to Slack, so the same status is reported once.
        reportedStatus: { type: String, default: null },
        // Fingerprint of the source's photo list. Photos are re-uploaded only when
        // the source's photos change, so admin photo edits survive normal syncs.
        photoSignature: { type: String, default: null }
    },
    // ============================================
    // TIMESTAMPS
    // ============================================
    createdAt: {
        type: Date,
        default: Date.now
    },
    updatedAt: {
        type: Date,
        default: Date.now
    }
});

// Middleware to update lastUpdated when coordinates change
productSchema.pre('save', async function (next) {
    this.updatedAt = Date.now();
    this.$locals.wasNew = this.isNew;

    if (this.isModified('coordinates.parcel') || this.isModified('coordinates.block')) {
        this.coordinates.lastUpdated = Date.now();
    }

    // Going live on /auctions turns the backend email sequence on. Admin can
    // still switch it off afterwards in Manage Listings.
    if (this.showOnAuctions && this.isModified('showOnAuctions')) {
        this.emailSequenceEnabled = true;
    }

    // Generate a stable, unique slug only when it's missing.
    // Once set it never changes, so landing-page URLs stay stable.
    if (!this.slug) {
        const base = slugify(`${this.street} ${this.city}`) || 'property';
        let candidate = base;
        let counter = 2;
        while (await this.constructor.findOne({ slug: candidate, _id: { $ne: this._id } })) {
            candidate = `${base}-${counter++}`;
        }
        this.slug = candidate;
    }

    next();
});

// A new property starts on auction round 1, so its bids and history are kept
// per round from the first auction on.
productSchema.post('save', async function (doc) {
    if (!doc.$locals.wasNew || doc.currentRoundId) return;
    try {
        const { ensureCurrentRound } = require('../../services/bidding/auctionRoundService');
        await ensureCurrentRound(doc);
    } catch (err) {
        console.error(`Failed to open auction round 1 for property ${doc._id}:`, err.message);
    }
});

module.exports = mongoose.model("productModel", productSchema);
