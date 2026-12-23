import { useState } from "react";
import { createRoot } from "react-dom/client";

import { FeedbackWidget } from "../../dist/react.js";

function App() {
  const [sent, setSent] = useState(0);
  return (
    <main style={{ fontFamily: "system-ui", padding: 32 }}>
      <h1>React demo</h1>
      <p id="sent">Sent: {sent}</p>
      <FeedbackWidget
        endpoint="/api/feedback"
        label="Report a bug"
        position="bottom-left"
        askEmail
        extra={{ userId: "u-42", app: "react-demo" }}
        onSent={() => setSent((n) => n + 1)}
      />
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
