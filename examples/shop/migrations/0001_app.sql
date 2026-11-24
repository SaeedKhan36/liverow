CREATE TABLE products(id INTEGER PRIMARY KEY, stock INTEGER NOT NULL);
CREATE TABLE orders(id INTEGER PRIMARY KEY, status TEXT);
CREATE TABLE order_lines(order_id INTEGER REFERENCES orders(id) ON DELETE CASCADE, product_id INTEGER REFERENCES products(id), quantity INTEGER, PRIMARY KEY(order_id,product_id));
