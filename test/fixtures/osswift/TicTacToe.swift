import SwiftUI

@main
struct TicTacToeApp: App {
    var body: some Scene {
        WindowGroup { BoardView() }
            .defaultSize(width: 360, height: 460)
            .windowResizability(.contentMinSize)
    }
}

@Observable
final class Game {
    private(set) var board = [String](repeating: "", count: 9)
    private(set) var turn = "X"

    private static let lines = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]]

    var winner: String? {
        Game.lines.first { !board[$0[0]].isEmpty && board[$0[0]] == board[$0[1]] && board[$0[1]] == board[$0[2]] }.map { board[$0[0]] }
    }
    var over: Bool { winner != nil || !board.contains("") }

    func play(_ i: Int) {
        guard board[i].isEmpty, !over else { return }
        board[i] = turn
        turn = turn == "X" ? "O" : "X"
    }
    func restart() {
        board = [String](repeating: "", count: 9)
        turn = "X"
    }
}

struct BoardView: View {
    @State private var game = Game()

    private var status: String {
        if let w = game.winner { return "\(w) wins" }
        return game.over ? "A draw" : "\(game.turn) is next"
    }

    var body: some View {
        VStack(spacing: 16) {
            Text(status).font(.title2)
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 8), count: 3), spacing: 8) {
                ForEach(0..<9, id: \.self) { i in
                    Button { game.play(i) } label: {
                        Text(game.board[i])
                            .font(.system(size: 44, weight: .bold))
                            .frame(maxWidth: .infinity, minHeight: 84)
                    }
                    .accessibilityLabel("Field \(i + 1), \(game.board[i].isEmpty ? "free" : game.board[i])")
                }
            }
            Button("New game", action: game.restart).keyboardShortcut("n")
        }
        .padding(20)
        .frame(minWidth: 320, minHeight: 420)
    }
}
