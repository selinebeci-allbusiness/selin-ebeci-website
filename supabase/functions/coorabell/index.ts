// Retired: Coorabell bookings now use yoga-checkout (the Bloom Yoga Ballina booking system on the `yoga` schema).
Deno.serve(() => new Response(JSON.stringify({ error: "retired" }), { status: 410, headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" } }));
