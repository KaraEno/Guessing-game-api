const express = require("express");
const Websocket = require("ws");
const http = require("http");
const { v4: uuidv4 } = require("uuid");
require("dotenv").config();

const app = express();
const server = http.createServer(app);
const PORT = process.env.PORT || 2000;
const wss = new Websocket.Server({ server });
let players = [];
let playerIndex = 0;
let currentGMId = null;
let activeRound = false;
let currentQuestion;
let currentAnswer;
let timer;

//Helper functions
const broadcast = (payload) => {
  wss.clients.forEach((client) => {
    if (client.readyState === Websocket.OPEN) {
      client.send(JSON.stringify(payload));
    }
  });
};

// Update players scores
const updateScores = () => {
  const scoreboard = players.map((p) => ({
    name: p.name,
    score: p.score,
    attempts: p.attempts,
  }));

  broadcast({
    type: "scoreboard",
    scores: scoreboard,
  });
};

// Reset the attempts of users
const resetAttempts = () => {
  return players.map((p) => (p.attempts = 3));
};

// Start Game round
const startRound = () => {
  if (activeRound) return;
  players.forEach((p) => (p.role = "player"));

  let gm = players[playerIndex % players.length];

  gm.role = "GM";

  if (!players.length) return;

  if (gm.userId === currentGMId && players.length < 4) {
    gm.ws.send(
      JSON.stringify({
        type: "error",
        category: "self",
        notice: "At least 3 players are required to start a game.",
      })
    );
    return;
  }

  if (gm.userId !== currentGMId) {
    gm.ws.send(
      JSON.stringify({
        type: "system",
        category: "self",
        notice: `You are the gamemaster. Please set a question`,
      })
    );
    currentGMId = gm.userId;
  }

  activeRound = true;
  resetAttempts();

  // Notify all users that the game has started
  broadcast({
    type: "start",
    time: 60,
    notice: "The game has started! Answer the question.",
  });

  timer = setTimeout(() => {
    endRound(null);
  }, 60000);
};

//End Game round
const endRound = (winner, guess) => {
  if (!activeRound) return;
  activeRound = false;
  clearTimeout(timer);
  if (winner) {
    winner.score += 10;
    broadcast({
      type: "system",
      category: "all",
      notice: `${winner.name} wins the round! Ans: ${guess}`,
    });
    broadcast({
      type: "system",
      category: "all",
      notice: `The game has ended, wait for the new Game Master to start a new game shortly`,
    });
  } else {
    broadcast({
      type: "system",
      category: "all",
      notice: "No winner for this round",
    });
    broadcast({
      type: "system",
      category: "all",
      notice: `The game has ended, wait for the new Game Master to start a new game shortly`,
    });
  }
  updateScores();
  playerIndex++;

  // --- GM rotation logic ---
  if (players.length > 0) {
    const prevGM = players.find((p) => p.role === "GM");
    players.forEach((p) => (p.role = "player"));
    const newGM = players[playerIndex % players.length];
    newGM.role = "GM";
    currentGMId = newGM.userId;

    // Notify the previous GM if they are still in the game and not the new GM
    if (prevGM && prevGM.userId !== newGM.userId) {
      prevGM.ws.send(
        JSON.stringify({
          type: "system",
          category: "self",
          notice: "You are no longer the GameMaster.",
        })
      );
    }

    newGM.ws.send(
      JSON.stringify({
        type: "system",
        category: "self",
        notice: "You are now the new GameMaster.",
      })
    );
    // Broadcast updated player roles to all clients
    broadcast({
      type: "players",
      players: players.map((p) => ({
        name: p.name,
        userId: p.userId,
        role: p.role,
      })),
    });

    broadcast({
      type: "roundEnded",
    });
  }
  // setTimeout(startRound, 5000);
};

// Process players answers
const handlePlayerAnswer = (player, guess) => {
  if (!activeRound) {
    player.ws.send(
      JSON.stringify({
        type: "error",
        notice: "Game has not started yet!",
      })
    );
    return;
  }

  if (player.attempts <= 0) {
    player.ws.send(
      JSON.stringify({
        type: "error",
        notice: "You have no attempt left for the round",
      })
    );
    return;
  }
  // Correct answer
  if (guess.trim().toLowerCase() === currentAnswer.trim().toLowerCase()) {
    endRound(player, guess);
    return;
  }

  player.attempts--;

  // Wrong answer
  player.ws.send(
    JSON.stringify({
      type: "system",
      category: "self",
      notice: `Wrong guess! Attempts left: ${player.attempts}`,
    })
  );
};

//Websocket connections
wss.on("connection", (ws) => {
  let displayName = "Anonymous";
  const userId = uuidv4();
  let player;

  ws.on("message", (message) => {
    try {
      const data = JSON.parse(message.toString());
      const name = data.sender;

      if (data.type === "join") {
        if (activeRound) {
          ws.send(
            JSON.stringify({
              type: "error",
              category: "join",
              notice:
                "You cannot join while a round is in progress. Please wait for the next one.",
            })
          );
          return;
        }
        if (players.some((p) => p.name === name)) {
          ws.send(
            JSON.stringify({
              type: "error",
              category: "join",
              notice: "Name already taken. Please choose another name.",
            })
          );
          return;
        }
        let role = "player";

        // If no players yet, this one becomes GM
        if (players.length === 0) {
          role = "GM";
          currentGMId = userId;

          ws.send(
            JSON.stringify({
              type: "system",
              category: "self",
              notice:
                "You are the GameMaster. Set a question and start the game.",
            })
          );
        }
        player = { userId, ws, name, score: 0, attempts: 3, role };
        players.push(player);
        updateScores();
        broadcast({
          type: "joined",
          user: { name, role, userId },
        });
        ws.send(
          JSON.stringify({
            type: "self",
            userID: userId,
            name: name,
          })
        );
        const payload = {
          type: "system",
          category: "all",
          notice: `${name} has joined the game!`,
        };
        broadcast(payload);
      } else if (data.type === "startRound") {
        broadcast({
          type: "question",
          notice: currentQuestion,
        });
        startRound();
      } else if (data.type === "setQuestion") {
        currentQuestion = data.question;
        currentAnswer = data.answer;
        broadcast({
          type: "question",
          notice: currentQuestion,
        });
      } else if (data.type === "answer") {
        if (player.role !== "GM") {
          handlePlayerAnswer(player, data.guess);
        } else {
          ws.send(
            JSON.stringify({
              type: "error",
              notice: "GameMaster cannot guess answers.",
            })
          );
        }
      }

      if (name) {
        displayName = name;
      }
    } catch (err) {
      console.log("error", err);
    }
  });

  ws.on("close", () => {
    const leavingPlayer = players.find((p) => p.ws === ws);
    if (!leavingPlayer) return;
    players = players.filter((p) => p.ws !== ws);

    // If no players remain, end the game
    if (players.length === 0) {
      clearTimeout(timer);
      activeRound = false;
      currentGMId = null;
      playerIndex = 0;
      currentQuestion = null;
      currentAnswer = null;

      return;
    }
    if (leavingPlayer?.role === "GM") {
      players.forEach((p) => (p.role = "player"));
      playerIndex = playerIndex % players.length;
      const newGM = players[playerIndex];
      newGM.role = "GM";
      currentGMId = newGM.userId;

      newGM.ws.send(
        JSON.stringify({
          type: "system",
          category: "self",
          notice: "You are now the new GameMaster.",
        })
      );
    }
    const payload = {
      type: "system",
      category: "all",
      notice: `${displayName} left the game`,
    };
    broadcast(payload);
    broadcast({
      type: "players",
      players: players.map((p) => ({
        name: p.name,
        userId: p.userId,
        role: p.role,
      })),
    });
    updateScores();
  });
});
app.use(express.json());

app.get("/", (req, res) => {
  res.status(200).json({ message: "Welcome to the home page" });
});

server.listen(PORT, () => {
  console.log(`Server running at Port ${PORT}`);
  console.log(`Web socket server running at Port ${PORT}`);
});
