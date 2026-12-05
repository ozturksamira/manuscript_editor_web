from pathlib import Path
import re
import unittest


ROOT = Path(__file__).resolve().parent.parent


class FrontendRegressionTest(unittest.TestCase):
    def test_editor_desktop_controls_and_export_contract(self):
        html = (ROOT / "public" / "editor.html").read_text(encoding="utf-8")
        self.assertIn('id="saveNowButton"', html)
        self.assertIn('onclick="openExportProject()"', html)
        self.assertIn('id="exportProjectButton"', html)
        self.assertIn("exportProjectFile('docx')", html)
        self.assertIn("exportProjectFile('pdf')", html)
        self.assertIn("exportProjectFile('txt')", html)
        self.assertIn("exportProjectFile('epub')", html)
        self.assertIn("exportProjectFile('md')", html)
        self.assertNotIn("Export HTML", html)
        self.assertNotIn("exportHtml", html)
        self.assertNotIn("onclick=" + '"exportDocx()"', html)
        self.assertIn('class="project-footer-actions"', html)
        self.assertIn('onclick="createProject()"', html)
        self.assertIn('id="fileInput"', html)
        self.assertIn(".editor-pane-tabs{display:none;", html)
        self.assertIn(".editor-pane-tabs{display:grid}", html)

    def test_editor_uses_real_section_pages_and_navigation(self):
        html = (ROOT / "public" / "editor.html").read_text(encoding="utf-8")
        self.assertIn(".editor.has-sections > .mm-section{display:none", html)
        self.assertIn(".editor.has-sections > .mm-section.mm-section-active{display:block}", html)
        self.assertIn('id="prevSection"', html)
        self.assertIn('id="nextSection"', html)
        self.assertIn("function navigateSection(delta)", html)
        self.assertIn("function jumpToOffsets(start,end)", html)
        self.assertIn("function findWordOccurrences(index,word)", html)
        self.assertNotIn("function openSidebarTab(", html)

    def test_issue_navigation_returns_to_writing_pane(self):
        html = (ROOT / "public" / "editor.html").read_text(encoding="utf-8")
        start = html.index("function selectAndScroll(range){")
        end = html.index("function jumpToOffsets", start)
        block = html[start:end]
        self.assertIn("setMobilePane('writing')", block)

    def test_analysis_uses_untrimmed_index_for_offsets(self):
        html = (ROOT / "public" / "editor.html").read_text(encoding="utf-8")
        self.assertIn("const manuscriptText=index.text;", html)
        self.assertNotIn("const manuscriptText=index.text.trim();", html)

    def test_projects_use_dom_event_handlers_for_menu_actions(self):
        html = (ROOT / "public" / "projects.html").read_text(encoding="utf-8")
        self.assertIn("rename.addEventListener", html)
        self.assertIn("remove.addEventListener", html)
        self.assertIn("async function renameProject(projectId,currentTitle)", html)
        self.assertIn("async function removeProject(projectId,title)", html)
        self.assertNotRegex(html, r'onclick="renameProject\(')
        self.assertNotRegex(html, r'onclick="removeProject\(')

    def test_editor_has_word_sort_search_and_bottom_jump(self):
        html = (ROOT / "public" / "editor.html").read_text(encoding="utf-8")
        self.assertIn("Most to least", html)
        self.assertIn("A–Z", html)
        self.assertIn("wordSearchPopover", html)
        self.assertIn("wordNext", html)
        self.assertIn("wordPrev", html)
        self.assertIn("writingJumpBottom", html)
        self.assertIn("manuscript-footer').scrollIntoView", html)
        self.assertIn("import('/importer.js')", html)
        importer = (ROOT / "public" / "importer.js").read_text(encoding="utf-8")
        self.assertIn("includeDefaultStyleMap: true", importer)

    def test_issue_text_removes_literal_newline_markers(self):
        html = (ROOT / "public" / "editor.html").read_text(encoding="utf-8")
        self.assertIn("replace(/\\\\n/g,' ')", html)
        self.assertIn("replace(/\\r?\\n/g,' ')", html)

    def test_editor_imports_pdf_and_keeps_actions_at_top(self):
        html = (ROOT / "public" / "editor.html").read_text(encoding="utf-8")
        self.assertIn('accept=".docx,.pdf,.txt,.md,.markdown,text/plain,text/markdown,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/pdf"', html)
        importer = (ROOT / "public" / "importer.js").read_text(encoding="utf-8")
        self.assertIn('lower.endsWith(".pdf")', importer)
        self.assertIn("pdfjs-dist@6.3.289", importer)
        self.assertIn('class="editor-top-actions"', html)
        self.assertIn('id="analyseButton"', html)
        self.assertIn('id="writingJumpBottom"', html)
        self.assertLess(html.index('class="editor-top-actions"'), html.index('class="paper-wrap"'))
        footer_start = html.index('<div class="manuscript-footer">')
        footer_end = html.index('</div>\\n      </div>', footer_start) if '</div>\\n      </div>' in html[footer_start:] else len(html)
        footer = html[footer_start:footer_end]
        self.assertNotIn('id="analyseButton"', footer)

    def test_editor_has_chapter_analysis_and_fixed_page_navigation(self):
        html = (ROOT / "public" / "editor.html").read_text(encoding="utf-8")
        self.assertIn('id="analyseChapterButton"', html)
        self.assertIn('onclick="analyseChapter()"', html)
        self.assertIn("async function analyseChapter()", html)
        self.assertIn("buildTextIndex(section)", html)
        self.assertIn("id=" + '"writingJumpTop"', html)
        self.assertIn("window.scrollTo({top:0,behavior:'smooth'})", html)
        self.assertIn("id=" + '"writingJumpBottom"', html)
        self.assertIn("position:fixed", html)
        self.assertIn('class="editor-pane-tabs"', html)
        self.assertIn('id="mobileIssuesTab"', html)
        self.assertIn('class="issues-screen"', html)
        self.assertIn("layout.classList.toggle('issues-mode',!writing)", html)
        self.assertNotIn('class="issues-panel" aria-label="Editorial issues"', html.split('class="issues-screen"', 1)[0])

    def test_analysis_refreshes_headings_and_contents(self):
        html = (ROOT / "public" / "editor.html").read_text(encoding="utf-8")
        # Analysis never turns paragraphs into headings; only import does,
        # and only for clear chapter markers (see tests/test_importer.mjs).
        self.assertNotIn("promoteEditorHeadingCandidates", html)
        self.assertIn("function sectionHeadingLevel(headings)", html)
        self.assertIn("function refreshEditorialStructure(checkHeadingCandidates)", html)
        self.assertIn("refreshEditorialStructure(false);", html)
        self.assertIn("Checking headings and refreshing Contents…", html)
        self.assertIn("refreshOutline();", html)

    def test_overused_word_navigation_re_resolves_target_range(self):
        html = (ROOT / "public" / "editor.html").read_text(encoding="utf-8")
        start = html.index("function findWordOccurrences(index,word){")
        end = html.index("function jumpToWord(word,progress){", start)
        block = html[start:end]
        self.assertIn("node:item.node", block)
        self.assertIn("nodeOffsetStart:match.index", block)
        self.assertIn("nodeOffsetEnd:match.index+match[0].length", block)

        start = html.index("function focusWordOccurrence(index,occurrenceIndex){")
        end = html.index("function moveWordOccurrence(delta){", start)
        block = html[start:end]
        self.assertIn("const freshMatches=findWordOccurrences(buildTextIndex(),index);", block)
        self.assertIn("freshTarget.nodeOffsetStart", block)
        self.assertIn("setIssueHighlight(range)", block)
        self.assertIn("scrollRangeIntoEditor(range)", block)
        self.assertIn("setActiveSection(sectionIndex,false)", block)
    def test_editor_uses_canonical_heading_structure_refresh(self):
        html = (ROOT / "public" / "editor.html").read_text(encoding="utf-8")
        self.assertIn("function sectionStructureNeedsSync()", html)
        self.assertIn("function rebuildSections()", html)
        self.assertIn("function getSelectionOffsets()", html)
        self.assertIn("function restoreSelectionOffsets(offsets)", html)
        importer = (ROOT / "public" / "importer.js").read_text(encoding="utf-8")
        self.assertIn("export function chapterMarker", importer)
        self.assertNotIn("titleCase", importer)
        self.assertIn("refreshEditorialStructure(false);", html)
        self.assertIn("Checking headings and refreshing Contents…", html)
        self.assertNotIn("refreshEditorialStructure(true);", html[html.index("async function analyseProject()"):])
        self.assertNotIn("const needsRebuild=!existing.length || Boolean(force) || headingCount>existing.length;", html)

    def test_contents_targets_actual_section_after_preface(self):
        html = (ROOT / "public" / "editor.html").read_text(encoding="utf-8")
        start = html.index("function refreshOutline(){")
        end = html.index("function issueCard(title,meta,copy,action){", start)
        block = html[start:end]
        self.assertIn("button.dataset.headingIndex=String(index);", block)
        self.assertIn("const currentHeadings=Array.from(editor.querySelectorAll('h1,h2,h3,h4,h5,h6'));", block)
        self.assertIn("setActiveSection(sectionIndex,true);", block)
        self.assertIn("target.scrollIntoView({behavior:'smooth',block:'center'});", block)
        self.assertIn("target===activeHeading", block)

    def test_overused_word_navigation_targets_live_text_node(self):
        html = (ROOT / "public" / "editor.html").read_text(encoding="utf-8")
        start = html.index("function findWordOccurrences(index,word){")
        end = html.index("function jumpToWord(word,progress){", start)
        block = html[start:end]
        self.assertIn("node:item.node", block)
        self.assertIn("nodeOffsetStart:match.index", block)
        self.assertIn("nodeOffsetEnd:match.index+match[0].length", block)

        start = html.index("function focusWordOccurrence(index,occurrenceIndex){")
        end = html.index("function moveWordOccurrence(delta){", start)
        block = html[start:end]
        self.assertIn("const freshMatches=findWordOccurrences(buildTextIndex(),index);", block)
        self.assertIn("freshTarget.nodeOffsetStart", block)
        self.assertIn("setIssueHighlight(range)", block)
        self.assertIn("scrollRangeIntoEditor(range)", block)
        self.assertIn("scrollRangeIntoEditor(range)", block)

    def test_editor_keeps_project_rename_delete_api_paths(self):
        html = (ROOT / "public" / "editor.html").read_text(encoding="utf-8")
        self.assertIn("'/api/projects/'+activeProjectId", html)
        self.assertIn("method:'DELETE'", html)

    def test_editor_persists_canonical_content_and_transient_issue_focus(self):
        html = (ROOT / "public" / "editor.html").read_text(encoding="utf-8")
        self.assertIn("function serializeEditorContent()", html)
        self.assertIn("clone.querySelectorAll('.mm-section')", html)
        self.assertIn("content:serializeEditorContent()", html)
        self.assertIn("function clearIssueHighlight()", html)
        self.assertIn("function setIssueHighlight(range)", html)
        self.assertIn("CSS.highlights.set('mm-editor-issue'", html)
        self.assertIn("::highlight(mm-editor-issue)", html)
        self.assertIn("setIssueHighlight(freshRange)", html)
        self.assertIn("clearIssueHighlight();", html)




    def test_save_tracks_edits_during_inflight_request(self):
        html = (ROOT / "public" / "editor.html").read_text(encoding="utf-8")
        self.assertIn("let manuscriptChangeVersion=0;", html)
        start = html.index("function scheduleSave()")
        end = html.index("document.addEventListener('visibilitychange'", start)
        block = html[start:end]
        self.assertIn("manuscriptChangeVersion+=1;", block)
        self.assertIn("let savedVersion=-1;", block)
        self.assertIn("do{", block)
        self.assertIn("}while(savedVersion!==manuscriptChangeVersion);", block)

    def test_editor_transitions_require_successful_save(self):
        html = (ROOT / "public" / "editor.html").read_text(encoding="utf-8")
        self.assertIn("const saved=await saveProject();if(!saved){renderProjectSelect();return}", html)
        self.assertIn("const saved=await saveProject();\n  if(!saved){showToast('Your current manuscript could not be saved. New project was cancelled.');return}", html)
        self.assertIn("if(hasText&&window.mmSnapshots)await window.mmSnapshots.add('Before importing '+file.name,before,{force:true});", html)
        self.assertIn("if(!saved)throw new Error('The file was imported, but it could not be saved. Your previous text is in History.');", html)
        self.assertIn("document.getElementById('projectsLink').addEventListener", html)

    def test_analysis_is_bound_to_current_manuscript(self):
        html = (ROOT / "public" / "editor.html").read_text(encoding="utf-8")
        self.assertIn("async function hashText(value)", html)
        self.assertIn("project.analysis.content_hash===manuscriptHash", html)
        self.assertIn("currentAnalysis.content_hash=await hashText(manuscriptText);", html)

    def test_mobile_issue_focus_can_scroll_the_page(self):
        html = (ROOT / "public" / "editor.html").read_text(encoding="utf-8")
        self.assertIn("const internallyScrollable=editor.scrollHeight>editor.clientHeight+2;", html)
        self.assertIn("window.scrollTo({top:Math.max(0,target),behavior:'smooth'});", html)

    def test_import_contract_is_shared_with_flask(self):
        app = (ROOT / "app.py").read_text(encoding="utf-8")
        self.assertIn("data = request.get_json(silent=True) or {}", app)
        self.assertIn("filename = str(data.get(\"filename\") or \"\").strip()[:255]", app)
        self.assertIn("content = str(data.get(\"content\") or \"\")", app)

    def test_editor_has_single_canonical_structure_refresh(self):
        html = (ROOT / "public" / "editor.html").read_text(encoding="utf-8")
        self.assertEqual(html.count("function refreshEditorialStructure(checkHeadingCandidates)"), 1)
        self.assertNotIn("const before=Array.from(editor.querySelectorAll(':scope > .mm-section')).length;", html)
        self.assertNotIn("</section>>", html)
        self.assertIn("const needsSync=checkHeadingCandidates||sectionStructureNeedsSync();", html)
        self.assertIn("const sections=normalizeSections(needsSync);", html)

    def test_issue_selection_focuses_editor_before_restoring_range(self):
        html = (ROOT / "public" / "editor.html").read_text(encoding="utf-8")
        self.assertIn("setIssueHighlight(freshRange)", html)
        self.assertIn("scrollRangeIntoEditor(freshRange)", html)
        self.assertIn("selection.removeAllRanges()", html)
        focus_start = html.index("function focusOffsets(")
        focus_end = html.index("function jumpToOffsets(", focus_start)
        focus_block = html[focus_start:focus_end]
        self.assertNotIn("selection.addRange(range)", focus_block)

if __name__ == "__main__":
    unittest.main()
