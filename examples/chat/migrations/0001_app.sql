CREATE TABLE members(channel TEXT NOT NULL, user TEXT NOT NULL, PRIMARY KEY(channel,user));
CREATE TABLE messages(id INTEGER PRIMARY KEY AUTOINCREMENT, channel TEXT NOT NULL, author TEXT NOT NULL, text TEXT NOT NULL);
CREATE INDEX messages_channel ON messages(channel,id);
INSERT INTO members VALUES('general','ana'),('general','ben');
