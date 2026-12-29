import {
  ArrowDown,
  ArrowRight,
  Captions,
  Clapperboard,
  Crop,
  Image as ImageIcon,
  MessageSquare,
  SlidersHorizontal,
  Upload,
} from "lucide-react";
import { EditComposer } from "./edit-composer";
import { StudioBrand } from "./studio-brand";

export default function LandingPage() {
  return (
    <div className="landing">
      <header className="landingNav">
        <StudioBrand />
        <nav aria-label="Main navigation">
          <a href="#editors">Editors</a>
          <a href="#workflow">How it works</a>
          <a href="/workspace">Workspace</a>
        </nav>
        <div className="landingAccess">
          <a href="/sign-in">Sign in</a>
          <a className="studioButton filled" href="/sign-up">
            Create account <ArrowRight />
          </a>
        </div>
      </header>
      <main>
        <section className="landingHero" aria-labelledby="landing-title">
          <div className="heroCopy">
            <h1 id="landing-title">
              Make the edit
              <br />
              you have in mind.
            </h1>
            <p>
              Upload a video or photo, describe what should change, and refine
              the result in Editori.
            </p>
            <a className="studioButton ghost" href="#start-edit">
              Start an edit <ArrowDown />
            </a>
          </div>
        </section>

        <section
          className="landingComposer"
          id="start-edit"
          aria-labelledby="composer-title"
        >
          <h2 id="composer-title">What are you editing?</h2>
          <EditComposer />
        </section>

        <section id="editors" className="landingSection">
          <div className="landingSectionHeading">
            <h2>Two ways to edit.</h2>
            <p>Pick the workspace that fits what you’re making.</p>
          </div>
          <div className="studioExhibits">
            <a className="studioExhibit" href="/start?mode=video">
              <div className="studioExhibitImage videoExhibit" />
              <div className="studioExhibitCopy">
                <Clapperboard />
                <div>
                  <h3>Video editor</h3>
                  <p>Trim clips, add captions, and reframe a timeline.</p>
                </div>
                <ArrowRight />
              </div>
            </a>
            <a className="studioExhibit" href="/start?mode=photo">
              <div className="studioExhibitImage photoExhibit" />
              <div className="studioExhibitCopy">
                <ImageIcon />
                <div>
                  <h3>Photo editor</h3>
                  <p>Crop, resize, retouch, and compare your results.</p>
                </div>
                <ArrowRight />
              </div>
            </a>
          </div>
        </section>

        <section id="workflow" className="landingSection workflowSection">
          <div className="landingSectionHeading">
            <h2>From source to export.</h2>
          </div>
          <ol className="landingSteps">
            <li>
              <Upload />
              <h3>Bring your media</h3>
              <p>Choose video or photo and upload your source.</p>
            </li>
            <li>
              <MessageSquare />
              <h3>Describe the change</h3>
              <p>Ask for the first edit and keep refining it in chat.</p>
            </li>
            <li>
              <SlidersHorizontal />
              <h3>Review and export</h3>
              <p>Check the proposal, apply it, and export your work.</p>
            </li>
          </ol>
        </section>

        <section className="landingSection landingDetail">
          <div>
            <Captions />
            <h2>Work with what was said.</h2>
            <p>
              Generate captions from your footage, correct them in the editor,
              and keep them with your cuts.
            </p>
          </div>
          <blockquote>
            “Add captions to the spoken audio and keep the opening shot.”
          </blockquote>
        </section>

        <section className="landingSection landingDetail">
          <div>
            <Crop />
            <h2>Frame it for the right screen.</h2>
            <p>
              Edit in widescreen, vertical, or square. Preview the framing
              before you export.
            </p>
          </div>
          <div className="frameSamples" aria-label="Available aspect ratios">
            <span>16:9</span>
            <span>9:16</span>
            <span>1:1</span>
          </div>
        </section>

        <section className="landingSection landingQuestions">
          <h2>Before you start</h2>
          <div>
            <details>
              <summary>Do I need an account?</summary>
              <p>
                Yes. Sign in to upload media, open the editor, and return to
                saved projects.
              </p>
            </details>
            <details>
              <summary>What can I export?</summary>
              <p>
                Export an MP4 video or a PNG frame from the video editor, or a
                PNG from the photo editor.
              </p>
            </details>
            <details>
              <summary>When does AI receive my media?</summary>
              <p>
                The configured AI provider receives media for tasks like footage
                analysis, captions, and photo retouching after you give
                permission.
              </p>
            </details>
          </div>
        </section>

        <section className="landingSection landingEnd">
          <h2>Start with your media.</h2>
          <a className="studioButton filled" href="#start-edit">
            Start an edit <ArrowRight />
          </a>
        </section>
      </main>
      <footer className="landingFooter">
        <StudioBrand />
        <a href="/workspace">
          Open your workspace <ArrowRight />
        </a>
      </footer>
    </div>
  );
}
