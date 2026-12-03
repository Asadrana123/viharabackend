const productModel = require("../../model/property/productModel");
const catchAsyncError = require("../../middleware/catchAsyncError");
const Errorhandler = require("../../utils/errorhandler");
const { hasAdminPanel } = require("../../utils/adminAccess");
const { resolvePropertyTimezone, utcToWallClock } = require("../../utils/resolveTimezone");
const { normalizeMarketDataUrl } = require("../../utils/marketDataUrl");
const { createTweakPercent, isValidTweakPercent } = require("../../services/property/priceTweakService");
const {
    bulletDisclaimersFor,
    legalSections,
    getPropertyDisclaimers,
    financingSectionsFor
} = require("../../config/property/termsAndConditions");
const { getDisclaimer: loadFinancingDisclaimer } = require("../../services/property/financingDisclaimer");
const { createProductWithFinancing } = require("../../services/property/financingService");
const { aiSearch, AiSearchError } = require("../../services/aiSearch/aiSearchService");

// Admin — bulk-create from uploaded JSON. Each file may be one object or an array;
// the frontend flattens them into a single array before sending.
exports.createProductsBulk = catchAsyncError(async (req, res, next) => {
    let items = req.body;
    if (!Array.isArray(items)) items = [items];   // accept a single object too
    if (items.length === 0) {
        return next(new Errorhandler("No property data provided", 400));
    }

    const created = [];
    const failed = [];

    // .create() per item so the pre-save hook runs (slug generation).
    for (let i = 0; i < items.length; i++) {
        try {
            const doc = await createProductWithFinancing(items[i], req.user);
            created.push({ _id: doc._id, slug: doc.slug, productName: doc.productName });
        } catch (err) {
            failed.push({ index: i, error: err.message });
        }
    }

    return res.status(created.length ? 201 : 400).json({
        success: created.length > 0,
        createdCount: created.length,
        failedCount: failed.length,
        created,
        failed
    });
});


// Internal fields the public property endpoints never send to non-admins:
// the market data source + price shift (would let anyone undo the shift), the
// reserve, other bidders' emails, seller / test-user / Brevo bookkeeping.
const PUBLIC_HIDDEN_FIELDS = [
    "marketSync", "reservePrice", "bidderEmails", "allowedTestUsers",
    "sellerIds", "bankId", "currentBidder", "brevoListId", "brevoOutboundSmsListId",
];

/**
 * The property as the detail endpoints return it: admins get the full document
 * (Manage Listings loads it from here), everyone else the public view.
 * auctionTimezone is the resolved IANA zone so the frontend can render the
 * auction banner in the property's local time — computed on read, never stored.
 */
function toProductResponse(product, user) {
    const out = { ...product.toObject(), auctionTimezone: resolvePropertyTimezone(product) };
    if (!hasAdminPanel(user)) {
        PUBLIC_HIDDEN_FIELDS.forEach((field) => { delete out[field]; });
    }
    return out;
}

exports.getProductById = catchAsyncError(async (req, res, next) => {
    const product = await productModel.findById(req.params.id);
    if (!product) {
        return next(new Errorhandler("Property not found", 404));
    }
    return res.json({ success: true, product: toProductResponse(product, req.user) });
});

exports.createProduct = catchAsyncError(async (req, res) => {
    const product = await createProductWithFinancing(req.body, req.user);
    return res.json({ success: true, addedProduct: product });
});

// Fields the public list needs: the auction card, the /auctions filters and map,
// the user dashboard, the home carousel and the landing-page deal carousels.
// Everything else (description, documents, full investmentData, reservePrice,
// bidderEmails, ...) is served only by the per-property detail endpoints.
const LISTING_PROJECTION = {
    slug: 1, productName: 1, street: 1, city: 1, county: 1, state: 1, zipCode: 1,
    image: 1, otherImages: { $slice: 5 },
    beds: 1, baths: 1, squareFootage: 1, lotSize: 1, yearBuilt: 1,
    propertyType: 1, assetType: 1, onlineOrInPerson: 1, buyingType: 1, condition: 1,
    occupancyStatus: 1, isVacant: 1, reportedVacant: 1,
    startBid: 1, currentBid: 1, auctionStartDate: 1, auctionEndDate: 1, status: 1,
    financing: 1, // buyer-safe: on/off, loan names, minimum down
    isLandingPage: 1, // the deal finder (/find) only offers deals that take leads
    "investmentData.valuation.ViharaValue": 1,
    "coordinates.parcel.lat": 1, "coordinates.parcel.lng": 1,
    "coordinates.block.lat": 1, "coordinates.block.lng": 1,
};

// Public auctions page — only properties the admin flagged as visible.
// Sold properties (only an admin marks a property sold) are never listed.
exports.getAllProducts = catchAsyncError(async (req, res) => {
    const userEmail = req.user?.email || null;

    const publicProducts = await productModel
        .find({ showOnAuctions: true, isTestProperty: { $ne: true }, status: { $ne: "sold" } })
        .select(LISTING_PROJECTION)
        .lean();

    // Authenticated users also get test properties whitelisted for their email
    let testProducts = [];
    if (userEmail) {
        testProducts = await productModel
            .find({ isTestProperty: true, allowedTestUsers: userEmail, status: { $ne: "sold" } })
            .select(LISTING_PROJECTION)
            .lean();
    }

    const allProducts = [...publicProducts, ...testProducts];
    return res.json({ success: true, count: allProducts.length, allProducts });
});

// Public — home page "Ask AI": a free-text search answered by Claude from the
// public listings. Returns the matches in ranked order, each with `aiReason`.
exports.aiSearchProducts = catchAsyncError(async (req, res, next) => {
    try {
        const { summary, suggestion, results } = await aiSearch(req.body?.query, LISTING_PROJECTION);
        return res.json({ success: true, summary, suggestion, count: results.length, results });
    } catch (err) {
        if (err instanceof AiSearchError) return next(new Errorhandler(err.message, err.status));
        console.error("AI search failed:", err);
        return next(new Errorhandler("AI search couldn't finish. Please try again.", 502));
    }
});

// Public — resolve a property by its slug (used by detail + landing pages).
exports.getProductBySlug = catchAsyncError(async (req, res, next) => {
    const product = await productModel.findOne({ slug: req.params.slug });
    if (!product) {
        return next(new Errorhandler("Property not found", 404));
    }
    return res.json({ success: true, product: toProductResponse(product, req.user) });
});

// Public — state-neutral Terms & Conditions (no property-specific section).
exports.getDefaultTerms = (req, res) => {
    return res.json({ success: true, bulletDisclaimers: bulletDisclaimersFor(), legalSections });
};

// Public — Terms & Conditions for one property, including its state compliance
// section. Same content the seller receives as a PDF when the auction closes.
// ?general=1 (the live auction room) leaves the state section out.
exports.getProductTermsBySlug = catchAsyncError(async (req, res, next) => {
    const product = await productModel
        .findOne({ slug: req.params.slug })
        .select("slug city county state yearBuilt financing")
        .lean();
    if (!product) {
        return next(new Errorhandler("Property not found", 404));
    }
    await loadFinancingDisclaimer(); // the Financing section's words, fresh
    if (req.query.general === "1") {
        // The shared sections, then Financing (when on) before the closing Important Notice.
        const sections = [...legalSections.slice(0, -1), ...financingSectionsFor(product), legalSections[legalSections.length - 1]];
        return res.json({ success: true, bulletDisclaimers: bulletDisclaimersFor(product), legalSections: sections });
    }
    return res.json({ success: true, ...getPropertyDisclaimers(product) });
});

// Admin — every property, unfiltered, for the Manage Listings tab.
// Each property is returned with its resolved timezone plus the auction
// start/end already expressed as wall-clock in that zone, so the admin edits
// local time directly. These are computed on the way out — nothing is stored.
exports.getAllProductsAdmin = catchAsyncError(async (req, res) => {
    const products = await productModel
        .find({})
        // zipCode is not displayed, but resolvePropertyTimezone needs it for split-zone states
        .select('productName street city state zipCode slug image showOnAuctions isLandingPage auctionEventLabel brevoListId brevoOutboundSmsListId emailSequenceEnabled isTestProperty status archived availableAreas startBid reservePrice minIncrement auctionStartDate auctionEndDate marketSync financing')
        .sort({ createdAt: -1 })
        .lean();

    const withTz = products.map((p) => {
        const timezone = resolvePropertyTimezone(p);
        return {
            ...p,
            timezone,
            auctionStartLocal: utcToWallClock(p.auctionStartDate, timezone),
            auctionEndLocal: utcToWallClock(p.auctionEndDate, timezone),
        };
    });

    return res.json({ success: true, count: withTz.length, products: withTz });
});

// Admin — update only the listing-control fields for one property.
exports.updateListingSettings = catchAsyncError(async (req, res, next) => {
    const { showOnAuctions, isLandingPage, auctionEventLabel, availableAreas, brevoListId, brevoOutboundSmsListId, emailSequenceEnabled } = req.body;

    const product = await productModel.findById(req.params.id);
    if (!product) {
        return next(new Errorhandler("Property not found", 404));
    }

    if (typeof showOnAuctions === 'boolean') product.showOnAuctions = showOnAuctions;
    if (typeof isLandingPage === 'boolean') product.isLandingPage = isLandingPage;
    if (typeof auctionEventLabel === 'string') product.auctionEventLabel = auctionEventLabel;
    // Backend property email sequence (E1, R1, R2, PT1) on/off for this property.
    if (typeof emailSequenceEnabled === 'boolean') product.emailSequenceEnabled = emailSequenceEnabled;

    // Per-landing-page Brevo list override. Accept a positive integer, or
    // null/"" to clear it (leads then fall back to the shared Property Leads list).
    if (brevoListId !== undefined) {
        if (brevoListId === null || brevoListId === "") {
            product.brevoListId = null;
        } else {
            const n = Number(brevoListId);
            if (!Number.isInteger(n) || n <= 0) {
                return next(new Errorhandler("Invalid brevoListId value", 400));
            }
            product.brevoListId = n;
        }
    }

    // Per-property outbound-SMS list (Outbound admin feature) — separate
    // field from brevoListId above. Same accepted shape: a positive integer,
    // or null/"" to clear it (the property then shows as "not set up for
    // outbound SMS" and can't be targeted by an outbound SMS campaign).
    if (brevoOutboundSmsListId !== undefined) {
        if (brevoOutboundSmsListId === null || brevoOutboundSmsListId === "") {
            product.brevoOutboundSmsListId = null;
        } else {
            const n = Number(brevoOutboundSmsListId);
            if (!Number.isInteger(n) || n <= 0) {
                return next(new Errorhandler("Invalid brevoOutboundSmsListId value", 400));
            }
            product.brevoOutboundSmsListId = n;
        }
    }

    // Validate manually — save() below runs with validateBeforeSave: false,
    // so the schema enum won't guard this field.
    if (availableAreas !== undefined) {
        const VALID_AREAS = ['Exterior', 'Kitchen', 'Bathroom', 'Living Room', 'Bedroom'];
        if (!Array.isArray(availableAreas) || availableAreas.some((a) => !VALID_AREAS.includes(a))) {
            return next(new Errorhandler("Invalid availableAreas value", 400));
        }
        product.availableAreas = availableAreas;
    }

    // validateBeforeSave: false — this endpoint only touches the listing fields
    // above; it must not be blocked by unrelated pre-existing data gaps on
    // legacy fields (auctionStartTime, eventID, etc). The pre('save') hook
    // (slug generation) still runs regardless of this flag.
    await product.save({ validateBeforeSave: false });

    return res.json({
        success: true,
        message: "Listing settings updated",
        product: {
            _id: product._id,
            slug: product.slug,
            showOnAuctions: product.showOnAuctions,
            isLandingPage: product.isLandingPage,
            auctionEventLabel: product.auctionEventLabel,
            availableAreas: product.availableAreas,
            brevoListId: product.brevoListId,
            brevoOutboundSmsListId: product.brevoOutboundSmsListId,
            emailSequenceEnabled: product.emailSequenceEnabled
        }
    });
});


// Admin — update only the BASIC descriptive details of one property (title,
// description, address, classification, specs). Auction terms, images, sellers,
// visibility and status each have their own endpoints and are left untouched.
const BASIC_TEXT_FIELDS = ["productName", "propertyDescription", "street", "city", "county", "state", "zipCode"];
const CLEARABLE_TEXT_FIELDS = ["propertyDescription", "county"];
const BASIC_NUMBER_FIELDS = ["beds", "baths", "squareFootage", "lotSize", "yearBuilt", "monthlyHOADues"];
const BASIC_ENUMS = {
    propertyType: { values: ['Single Family', 'Condo, Townhouse, other single unit', 'Multi-family', 'Land'], required: true },
    assetType: { values: ['Reo Bank Owned', 'Foreclosure Homes', 'Short Sale'], required: false },
    occupancyStatus: { values: ['Vacant', 'Occupied', 'Reported Vacant'], required: false },
};

exports.updateProductBasicDetails = catchAsyncError(async (req, res, next) => {
    const product = await productModel.findById(req.params.id);
    if (!product) {
        return next(new Errorhandler("Property not found", 404));
    }

    const b = req.body || {};

    // Text — trim. Title + address are required on the model, so ignore any
    // attempt to blank them; only the description and county may be cleared.
    BASIC_TEXT_FIELDS.forEach((k) => {
        if (b[k] === undefined) return;
        const val = b[k] === null ? "" : String(b[k]).trim();
        if (val === "" && !CLEARABLE_TEXT_FIELDS.includes(k)) return;
        product[k] = val;
    });

    // Numbers — "" / null clears to null; reject negatives / NaN.
    for (const k of BASIC_NUMBER_FIELDS) {
        if (b[k] === undefined) continue;
        if (b[k] === null || b[k] === "") { product[k] = null; continue; }
        const n = Number(b[k]);
        if (!Number.isFinite(n) || n < 0) {
            return next(new Errorhandler(`Invalid value for ${k}`, 400));
        }
        product[k] = n;
    }

    // Enums — validate against the schema's allowed values. Blank clears an
    // optional enum but never a required one.
    for (const [k, cfg] of Object.entries(BASIC_ENUMS)) {
        if (b[k] === undefined) continue;
        const val = b[k] === null ? "" : String(b[k]).trim();
        if (val === "") {
            if (cfg.required) continue;
            product[k] = null;
            continue;
        }
        if (!cfg.values.includes(val)) {
            return next(new Errorhandler(`Invalid value for ${k}`, 400));
        }
        product[k] = val;
    }

    // validateBeforeSave:false — same rationale as updateListingSettings: this
    // endpoint only touches the basic fields above and must not be blocked by
    // unrelated legacy gaps on required auction fields. The slug hook only
    // regenerates when slug is missing, so editing the address never changes a
    // live URL.
    await product.save({ validateBeforeSave: false });

    return res.json({
        success: true,
        message: "Property details updated",
        product: {
            _id: product._id, slug: product.slug,
            productName: product.productName, propertyDescription: product.propertyDescription,
            street: product.street, city: product.city, county: product.county,
            state: product.state, zipCode: product.zipCode,
            propertyType: product.propertyType, assetType: product.assetType,
            occupancyStatus: product.occupancyStatus,
            beds: product.beds, baths: product.baths, squareFootage: product.squareFootage,
            lotSize: product.lotSize, yearBuilt: product.yearBuilt, monthlyHOADues: product.monthlyHOADues,
        }
    });
});

// Admin — remove or reorder a property's photos (Manage Listings → Photos).
// body: { photos: [url, ...] } — first = main photo. Only URLs the property
// already has are accepted, so this can drop or reorder photos, never add one.
exports.updateProductPhotos = catchAsyncError(async (req, res, next) => {
    const product = await productModel.findById(req.params.id);
    if (!product) {
        return next(new Errorhandler("Property not found", 404));
    }

    const { photos } = req.body || {};
    if (!Array.isArray(photos) || photos.some((p) => typeof p !== "string" || !p)) {
        return next(new Errorhandler("photos must be a list of photo links", 400));
    }
    const existing = new Set([product.image, ...(product.otherImages || [])].filter(Boolean));
    if (photos.some((p) => !existing.has(p))) {
        return next(new Errorhandler("Only the property's existing photos can be kept", 400));
    }
    const unique = [...new Set(photos)];

    product.image = unique[0] || "";
    product.otherImages = unique.slice(1);
    // validateBeforeSave:false — same rationale as updateListingSettings.
    await product.save({ validateBeforeSave: false });

    return res.json({
        success: true,
        message: "Photos updated",
        product: { _id: product._id, image: product.image, otherImages: product.otherImages },
    });
});

// Admin — market data sync settings for one property (Manage Listings).
// body (all optional):
//   url                : market data listing link; "" / null unlinks (weekly sync stops)
//   enabled            : false pauses the weekly sync, true resumes it
//   dismissStatusAlert : true clears the "Market data status changed" flag
// Touches only marketSync — nothing else on the property.
exports.updateMarketSyncSettings = catchAsyncError(async (req, res, next) => {
    const { url, enabled, dismissStatusAlert } = req.body || {};

    const product = await productModel.findById(req.params.id);
    if (!product) {
        return next(new Errorhandler("Property not found", 404));
    }
    const sync = product.marketSync;

    if (url !== undefined) {
        if (url === null || String(url).trim() === "") {
            sync.url = null;
        } else {
            const clean = normalizeMarketDataUrl(String(url));
            if (!clean) {
                return next(new Errorhandler("Enter a valid market data listing link (https://.../homedetails/...)", 400));
            }
            if (clean !== sync.url) {
                // A different listing: start its sync history fresh.
                sync.url = clean;
                sync.lastSyncedAt = null;
                sync.lastStatus = null;
                sync.lastError = null;
                sync.marketStatus = null;
                sync.statusAlert = null;
                sync.photoSignature = null;
            }
            if (!isValidTweakPercent(sync.tweakPercent)) sync.tweakPercent = createTweakPercent();
        }
    }

    if (enabled !== undefined) {
        if (typeof enabled !== "boolean") {
            return next(new Errorhandler("enabled must be true or false", 400));
        }
        sync.enabled = enabled;
    }

    if (dismissStatusAlert === true) sync.statusAlert = null;

    // validateBeforeSave:false — same rationale as updateListingSettings.
    await product.save({ validateBeforeSave: false });

    return res.json({
        success: true,
        message: "Market data sync settings updated",
        marketSync: product.marketSync,
    });
});
