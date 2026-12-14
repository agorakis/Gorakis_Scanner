import { GoogleGenerativeAI } from "@google/generative-ai";

export default async function handler(req, res) {
  // CORS Headers
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "POST")
    return res.status(405).json({ error: "Μη επιτρεπτή μέθοδος." });

  try {
    const { query, imageBase64, mimeType } = req.body;
    let searchTerm = query ? query.trim() : "";

    // Βήμα 1: Αν στάλθηκε φωτογραφία, διάβασέ την με το Gemini
    if (imageBase64) {
      if (!process.env.GEMINI_API_KEY) {
        return res
          .status(500)
          .json({ error: "Λείπει το GEMINI_API_KEY από τις ρυθμίσεις." });
      }

      const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
      const model = genAI.getGenerativeModel({
        model: "gemini-2.5-flash",
        generationConfig: { responseMimeType: "application/json" },
      });

      const prompt = `Είσαι βοηθός καταστήματος παιδικών ρούχων (gorakis.gr). Δες την ετικέτα του ρούχου στη φωτογραφία και βρες τον κωδικό μοντέλου (Style/Art) και τον κωδικό χρώματος (Color). Αγνόησε barcodes (EAN), τιμές και οδηγίες πλυσίματος.
      Κανόνες μορφοποίησης για το gorakis.gr:
      - Για Mayoral: Αν βλέπεις π.χ. Art 1811 και Color 15, στο site γράφεται με μηδενικά μπροστά ως "01811-015" (5ψήφιο style - 3ψήφιο color). Επίστρεψε "01811-015".
      - Για Minerva: Συνήθως είναι της μορφής "53428-865".
      - Για Evita, Nek, Trax κ.λπ.: Επίστρεψε τον 5ψήφιο ή 6ψήφιο κωδικό προϊόντος (π.χ. "239019" ή "21824").
      Επίστρεψε ΑΥΣΤΗΡΑ μόνο JSON της μορφής: { "searchTerm": "ο_κωδικός" }`;

      const imagePart = {
        inlineData: {
          data: imageBase64,
          mimeType: mimeType || "image/jpeg",
        },
      };

      const aiResult = await model.generateContent([prompt, imagePart]);
      const parsed = JSON.parse(aiResult.response.text());
      searchTerm = parsed.searchTerm ? parsed.searchTerm.trim() : "";

      if (!searchTerm) {
        return res
          .status(400)
          .json({
            error:
              "Δεν μπόρεσε να διαβαστεί κωδικός από την ετικέτα. Δοκιμάστε ξανά ή πληκτρολογήστε τον.",
          });
      }
    }

    if (!searchTerm) {
      return res
        .status(400)
        .json({ error: "Παρακαλώ εισάγετε κωδικό ή ανεβάστε φωτογραφία." });
    }

    // Βήμα 2: Αναζήτηση στο WooCommerce API
    const wcUrl = process.env.WC_URL.replace(/\/$/, "");
    const auth = Buffer.from(
      `${process.env.WC_CONSUMER_KEY}:${process.env.WC_CONSUMER_SECRET}`,
    ).toString("base64");
    const headers = { Authorization: `Basic ${auth}` };

    let wcResponse = await fetch(
      `${wcUrl}/wp-json/wc/v3/products?search=${encodeURIComponent(searchTerm)}&status=publish&per_page=10`,
      { headers },
    );
    let products = await wcResponse.json();

    // Fallback: Αν δεν βρέθηκε το "01811-015", ψάξε μόνο το "01811" ή "1811"
    if (
      (!Array.isArray(products) || products.length === 0) &&
      searchTerm.includes("-")
    ) {
      const styleOnly = searchTerm.split("-")[0];
      wcResponse = await fetch(
        `${wcUrl}/wp-json/wc/v3/products?search=${encodeURIComponent(styleOnly)}&status=publish&per_page=10`,
        { headers },
      );
      products = await wcResponse.json();
    }

    if (!Array.isArray(products) || products.length === 0) {
      return res.status(200).json({ searchTerm, products: [] });
    }

    // Βήμα 3: Φέρε τις παραλλαγές (μεγέθη) για κάθε προϊόν που βρέθηκε
    const formattedProducts = await Promise.all(
      products.map(async (product) => {
        let available_sizes = [];

        if (product.type === "variable") {
          const varRes = await fetch(
            `${wcUrl}/wp-json/wc/v3/products/${product.id}/variations?per_page=100`,
            { headers },
          );
          const variations = await varRes.json();

          if (Array.isArray(variations)) {
            available_sizes = variations
              .filter((v) => v.stock_quantity !== null && v.stock_quantity > 0)
              .map((v) => ({
                size:
                  v.attributes && v.attributes[0]
                    ? v.attributes[0].option
                    : "Μέγεθος",
                quantity: v.stock_quantity,
              }));
          }
        }

        return {
          id: product.id,
          name: product.name,
          permalink: product.permalink,
          image:
            product.images && product.images[0]
              ? product.images[0].src
              : "https://placeholder.com",
          price: product.price,
          regular_price: product.regular_price,
          sale_price: product.sale_price,
          available_sizes,
        };
      }),
    );

    return res.status(200).json({ searchTerm, products: formattedProducts });
  } catch (error) {
    console.error("API Error:", error);
    return res
      .status(500)
      .json({
        error: "Παρουσιάστηκε σφάλμα κατά την αναζήτηση. Δοκιμάστε ξανά.",
      });
  }
}
