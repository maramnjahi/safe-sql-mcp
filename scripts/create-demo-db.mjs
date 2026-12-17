// Creates demo.db: a small shop database used in the README examples.
import Database from "better-sqlite3";
import { rmSync } from "node:fs";

const path = process.argv[2] ?? "demo.db";
rmSync(path, { force: true });
const db = new Database(path);
db.exec(`
  CREATE TABLE customers (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    city TEXT
  );
  CREATE TABLE products (id INTEGER PRIMARY KEY, name TEXT NOT NULL, price REAL NOT NULL);
  CREATE TABLE orders (
    id INTEGER PRIMARY KEY,
    customer_id INTEGER NOT NULL REFERENCES customers(id),
    product_id INTEGER NOT NULL REFERENCES products(id),
    quantity INTEGER NOT NULL,
    ordered_at TEXT NOT NULL
  );
`);
const cities = ["Tunis", "Sfax", "Sousse", "Bizerte"];
const insertCustomer = db.prepare("INSERT INTO customers (name, email, password_hash, city) VALUES (?, ?, ?, ?)");
const insertProduct = db.prepare("INSERT INTO products (name, price) VALUES (?, ?)");
const insertOrder = db.prepare("INSERT INTO orders (customer_id, product_id, quantity, ordered_at) VALUES (?, ?, ?, ?)");
db.transaction(() => {
  for (let i = 1; i <= 20; i++) insertCustomer.run(`Customer ${i}`, `customer${i}@example.com`, `hash-${i}`, cities[i % 4]);
  ["Keyboard", "Mouse", "Monitor", "Headset", "Webcam"].forEach((name, i) => insertProduct.run(name, 20 + i * 35));
  for (let i = 0; i < 300; i++) insertOrder.run((i % 20) + 1, (i % 5) + 1, (i % 3) + 1, `2026-${String((i % 12) + 1).padStart(2, "0")}-15`);
})();
db.close();
console.log(`Created ${path}`);
